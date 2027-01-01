// Controllers translate requests and responses; services own the behaviour.
import {
  Body,
  Controller,
  Get,
  Post,
  UseGuards,
  Module,
  Param,
  Query,
  Req,
  Sse,
  Header,
  HttpCode,
  HttpException,
  BadRequestException,
  ConflictException,
  NotFoundException,
  ValidationPipe,
} from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { register } from "prom-client";
import { timer, concatMap, from } from "rxjs";
import type { Request } from "express";
import { Sessions, SessionGuard } from "./auth";
import { db, Ledger, Revision, Prediction } from "./store";
import { Command, Login } from "./hearing";
import { charter, analyse, plan, compile, decode, report } from "./logic";
import { MarginNote, Note, visible } from "./mail";
import * as law from "./law";
import * as jobs from "./jobs";
import * as cases from "./cases";
import { edition } from "./press";

type Actor = Request & { actor: string };
const text = (v: unknown, what: string, max = 20000) => {
  if (typeof v !== "string" || !v.trim() || v.length > max)
    throw new BadRequestException("Supply " + what);
  return v;
};
const parsed = (source: string) => {
  try {
    return law.compileDoc(JSON.parse(source));
  } catch (e) {
    throw new BadRequestException((e as Error).message);
  }
};
// Per-client bound on analysis, per replica.
const recent = new Map<string, number[]>();
function budget(actor: string, limit = 120) {
  const now = Date.now();
  const used = (recent.get(actor) ?? []).filter((t) => now - t < 60000);
  if (used.length >= limit)
    throw new HttpException("Analysis limit reached; retry later", 429);
  recent.set(actor, [...used, now]);
}

@Controller()
class OperationsController {
  @Get("health") async health() {
    await db.query("SELECT 1");
    return { ok: true, node: hostname() };
  }
  @Get("health/live") live() {
    return { ok: true };
  }
  @Get("metrics")
  @Header("Content-Type", "text/plain; version=0.0.4")
  metrics() {
    return register.metrics();
  }
}
@Controller()
class AuthController {
  constructor(private readonly sessions: Sessions) {}
  @Post("login") login(@Body() input: Login) {
    return this.sessions.login(input.name, input.password);
  }
  @Post("refresh") refresh(@Body() data: { refresh?: string }) {
    return this.sessions.renew(data?.refresh ?? "");
  }
  @Post("logout") logout(@Body() data: { refresh?: string }) {
    return this.sessions.logout(data?.refresh ?? "");
  }
}
@Controller("api")
@UseGuards(SessionGuard)
class HearingController {
  constructor(private readonly ledger: Ledger) {}
  @Get("hearing/:id") state(@Param("id") id: string, @Query("at") at?: string) {
    return this.ledger.read(id, at === undefined ? undefined : Number(at));
  }
  @Get("hearing/:id/events") events(@Param("id") id: string) {
    return this.ledger.events(id);
  }
  @Post("hearing/:id") command(
    @Param("id") id: string,
    @Body(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        expectedType: Command,
      }),
    )
    c: Command,
    @Req() req: Actor,
  ) {
    return this.ledger.apply(id, c, req.actor);
  }
  // Resume with ?after=<last applied version>; every event carries its version.
  @Sse("hearing/:id/feed") feed(
    @Param("id") id: string,
    @Query("after") after = "0",
    @Req() req?: Request,
  ) {
    let cursor = Number(req?.headers["last-event-id"] ?? after) || 0;
    return timer(0, 700).pipe(
      concatMap(() => this.ledger.events(id)),
      concatMap((rows) =>
        from(
          rows
            .filter((e) => e.version > cursor)
            .map((e) => {
              cursor = e.version;
              return { id: String(cursor), data: e };
            }),
        ),
      ),
    );
  }
  @Get("hearing/:id/ruling") async ruling(@Param("id") id: string) {
    const rows = await this.ledger.events(id);
    const head = await this.ledger.head(id);
    const P = law.compileDoc(charter);
    return {
      text: cases.ruling(
        P,
        rows.map((e) => ({
          version: e.version,
          action: e.command.action,
          letter: e.command.letter,
          word: e.snapshot.trace.at(-1)!,
        })),
        law.effective(P, head.permits ?? []),
      ),
    };
  }
}
@Controller("api")
@UseGuards(SessionGuard)
class NotesController {
  constructor(private readonly ledger: Ledger) {}
  @Get("hearing/:id/notes") async notes(@Param("id") id: string) {
    const rows = await db
      .getRepository(MarginNote)
      .find({ where: { hearing: id }, order: { uid: "ASC" } });
    return {
      rows,
      visible: visible(rows.map((r) => ({ ...r.payload, actor: r.actor }))),
    };
  }
  @Post("hearing/:id/notes") async write(
    @Param("id") id: string,
    @Body() note: Note,
    @Req() req: Actor,
  ) {
    note.text = note.text.trim();
    if (!note.text) throw new BadRequestException("Empty label");
    if (note.version > (await this.ledger.head(id)).version)
      throw new BadRequestException("Unknown version");
    const repo = db.getRepository(MarginNote),
      uid = id + ":" + note.tag;
    const same = (p: Note) =>
      JSON.stringify([p.op, p.version, p.text, [...p.seen].sort()]);
    const prev = await repo.findOneBy({ uid });
    if (prev && (prev.actor !== req.actor || same(prev.payload) !== same(note)))
      throw new ConflictException("Note tag in use");
    if (!prev)
      await repo.insert({ uid, actor: req.actor, hearing: id, payload: note });
    return this.notes(id);
  }
}
@Controller("api")
@UseGuards(SessionGuard)
class AnalysisController {
  @Get("charter") charter() {
    return charter;
  }
  @Get("hearing/:id/plan") plan(@Req() req: Actor) {
    budget(req.actor);
    return plan();
  }
  @Get("hearing/:id/analysis") analysis(
    @Req() req: Actor,
    @Query("permits") ids = "",
  ) {
    budget(req.actor);
    return analyse(ids ? ids.split(",") : []);
  }
  @Post("hearing/:id/check") check(
    @Body() data: { bits: string; permits?: string[] },
  ) {
    if (
      typeof data?.bits !== "string" ||
      data.bits.length !== charter.letters.length ||
      /[^01]/.test(data.bits)
    )
      throw new BadRequestException("Invalid word");
    return report(decode(data.bits), compile(data.permits));
  }
  // The server's half of the browser-versus-server comparison.
  @Post("preview") preview(
    @Body() data: { source?: string },
    @Req() req: Actor,
  ) {
    budget(req.actor);
    const P = parsed(text(data?.source, "the charter source"));
    const bits = law.toBits(P);
    return {
      canonical: law.canonical(P),
      requested: Array.from({ length: 1 << P.letters.length }, (_, S) =>
        law.word(P, law.requested(bits, S)),
      ),
    };
  }
  // Archives an accepted revision with its exact input. It never replaces the
  // active charter, so a malformed or new revision cannot touch open hearings.
  @Post("revisions") async revise(
    @Body() data: { source?: string },
    @Req() req: Actor,
  ) {
    const source = text(data?.source, "the charter source");
    const canonical = law.canonical(parsed(source));
    const sha256 = createHash("sha256").update(source).digest("hex");
    const repo = db.getRepository(Revision);
    if (!(await repo.findOneBy({ sha256 })))
      await repo.insert({ sha256, source, actor: req.actor });
    return { sha256, canonical };
  }
  @Post("jobs") @HttpCode(202) submit(
    @Body() data: law.PlanOptions,
    @Req() req: Actor,
  ) {
    budget(req.actor, 30);
    const known = ["courierLoses", "immune", "excluded"];
    const list = (v: unknown) =>
      v === undefined ||
      (Array.isArray(v) &&
        v.length <= 8 &&
        v.every((x) => typeof x === "string"));
    if (
      Object.keys(data ?? {}).some((k) => !known.includes(k)) ||
      !list(data?.immune) ||
      !list(data?.excluded)
    )
      throw new BadRequestException("Unknown job option");
    return jobs.submit(req.actor, data ?? {});
  }
  @Get("jobs/:id") async job(@Param("id") id: string) {
    const s = await jobs.status(id);
    if (!s) throw new NotFoundException("Unknown job");
    return s;
  }
  @Post("jobs/:id/cancel") async cancel(@Param("id") id: string) {
    const s = await jobs.cancel(id);
    if (!s) throw new NotFoundException("Unknown job");
    return { status: s };
  }
}
@Controller("api")
@UseGuards(SessionGuard)
class PublicationController {
  @Get("hearing/:id/bulletins") bulletins(@Param("id") id: string) {
    return edition(id);
  }
}
@Controller("api/appeal")
@UseGuards(SessionGuard)
class AppealController {
  private async find(id: string) {
    const row = await db.getRepository(Prediction).findOneBy({ id });
    if (!row) throw new NotFoundException("Unknown prediction");
    return row;
  }
  @Get("predictions") list() {
    return db.getRepository(Prediction).find({ order: { at: "ASC" } });
  }
  // Recorded before anything is computed; the input is never updated.
  @Post("predictions") async record(
    @Body() data: Record<string, string>,
    @Req() req: Actor,
  ) {
    const input = {
      oldSource: text(data?.oldSource, "the original charter"),
      newSource: text(data?.newSource, "the changed charter"),
      conclusion: text(data?.conclusion, "a conclusion", 20),
      expected: text(data?.expected, "changes or same", 10),
      reason: text(data?.reason, "a reason", 1000),
    };
    parsed(input.oldSource);
    parsed(input.newSource);
    if (
      !(cases.CONCLUSIONS as readonly string[]).includes(input.conclusion) ||
      !["changes", "same"].includes(input.expected)
    )
      throw new BadRequestException("Unknown conclusion or expectation");
    const row = {
      id: randomUUID(),
      actor: req.actor,
      at: new Date().toISOString(),
      input,
      result: null,
      corrections: [],
    };
    await db.getRepository(Prediction).insert(row as any);
    return row;
  }
  @Post("predictions/:id/run") async run(@Param("id") id: string) {
    const row = await this.find(id);
    if (!row.result) {
      const { oldSource, newSource, conclusion, expected } = row.input;
      const result = cases.compareCases(
        JSON.parse(oldSource),
        JSON.parse(newSource),
      );
      row.result = {
        ...result,
        predictionHeld:
          result.changed.includes(conclusion) === (expected === "changes"),
      };
      await db.getRepository(Prediction).update(id, { result: row.result });
    }
    return row;
  }
  @Post("predictions/:id/corrections") async correct(
    @Param("id") id: string,
    @Body() data: { text?: string },
  ) {
    const row = await this.find(id);
    const corrections = [
      ...row.corrections,
      { at: new Date().toISOString(), text: text(data?.text, "text", 1000) },
    ];
    await db.getRepository(Prediction).update(id, { corrections });
    return { ...row, corrections };
  }
  @Get("predictions/:id/bundle") async bundle(@Param("id") id: string) {
    return {
      release: process.env.RELEASE || "unreleased",
      exportedAt: new Date().toISOString(),
      prediction: await this.find(id),
    };
  }
}

@Module({
  controllers: [AuthController],
  providers: [Sessions],
})
class AuthModule {}
@Module({ controllers: [HearingController], providers: [Ledger] })
class HearingModule {}
@Module({ controllers: [NotesController], providers: [Ledger] })
class NotesModule {}
@Module({ controllers: [AnalysisController] })
class AnalysisModule {}
@Module({ controllers: [PublicationController] })
class PublicationModule {}
@Module({ controllers: [AppealController] })
class AppealModule {}
@Module({
  controllers: [OperationsController],
  providers: [SessionGuard],
  imports: [
    AuthModule,
    HearingModule,
    NotesModule,
    AnalysisModule,
    PublicationModule,
    AppealModule,
  ],
})
export class App {}
