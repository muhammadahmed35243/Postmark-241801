import { MarginNote, Dispatch, Bulletin } from "./mail";
import { current, start } from "./trace";
import {
  DataSource,
  Entity,
  Column,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  Index,
  EntityManager,
} from "typeorm";
import {
  Injectable,
  ConflictException,
  BadRequestException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { createClient } from "redis";
import { Command, State, decide, opening, view } from "./hearing";
import { Counter, Histogram } from "prom-client";
@Entity()
export class Revision {
  @PrimaryColumn() sha256!: string;
  @Column("text") source!: string;
  @Column() actor!: string;
}
@Entity()
export class Hearing {
  @PrimaryColumn() id!: string;
  @Column("simple-json") state!: State;
}
@Entity()
@Index(["hearing", "version"], { unique: true })
@Index(["hearing", "key"], { unique: true })
export class Decision {
  @PrimaryGeneratedColumn() seq!: number;
  @Column() hearing!: string;
  @Column() version!: number;
  @Column() actor!: string;
  @Column() key!: string;
  @Column("simple-json") command!: Command;
  @Column("simple-json") snapshot!: State;
  @Column() at!: string;
}
@Entity()
export class Receipt {
  @PrimaryColumn() hearing!: string;
  @PrimaryColumn() key!: string;
  @Column() actor!: string;
  @Column("simple-json") command!: Command;
  @Column("simple-json") response!: any;
  @Column() at!: string;
}
@Entity()
export class Session {
  @PrimaryColumn() sid!: string;
  @Column() actor!: string;
  @Column() refresh!: string; // SHA-256 of the current renewal secret
  @Column() revoked!: boolean;
  @Column() expires!: number;
}
@Entity()
export class Job {
  @PrimaryColumn() id!: string;
  @Column() actor!: string;
  @Column() status!: string;
  @Column("simple-json") charter!: any;
  @Column() revision!: string;
  @Column("simple-json") options!: any;
  @Column() cursor!: number;
  @Column() total!: number;
  @Column("simple-json") rows!: any[];
  @Column({ type: String, nullable: true }) leaseOwner!: string | null;
  @Column("float") leaseUntil!: number;
  @Column() fence!: number;
  @Column({ type: String, nullable: true }) failure!: string | null;
}
@Entity()
export class Prediction {
  @PrimaryColumn() id!: string;
  @Column() actor!: string;
  @Column() at!: string;
  @Column("simple-json") input!: any; // frozen: never updated
  @Column("simple-json", { nullable: true }) result!: any;
  @Column("simple-json") corrections!: any[];
}
export const url = process.env.DATABASE_URL;
const common = {
  entities: [
    Revision,
    Hearing,
    Decision,
    Receipt,
    Session,
    Job,
    Prediction,
    MarginNote,
    Dispatch,
    Bulletin,
  ],
  synchronize: !url, // PostgreSQL uses ops/migrations
};
export const db = new DataSource(
  url
    ? { type: "postgres", url, ...common }
    : {
        type: "sqljs",
        location: process.env.DB_FILE || "postmark.sqlite",
        autoSave: true,
        ...common,
      },
);
// SQL.js is one connection: serialise writers. PostgreSQL uses real locks.
let tail: Promise<unknown> = Promise.resolve();
export function atomically<T>(
  work: (manager: EntityManager) => Promise<T>,
): Promise<T> {
  if (url) return db.transaction(work);
  const op = tail.then(() => db.transaction(work));
  tail = op.catch(() => {});
  return op;
}
const hits = new Counter({
  name: "postmark_cache_reads_total",
  help: "Read paths",
  labelNames: ["result"],
});
const commits = new Counter({
  name: "postmark_decisions_total",
  help: "Decisions",
  labelNames: ["action"],
});
const waits = new Histogram({
  name: "postmark_transaction_seconds",
  help: "Decision transaction time including lock waits",
  buckets: [0.005, 0.02, 0.05, 0.1, 0.5, 1, 3],
});
const cache = process.env.REDIS_URL
  ? createClient({ url: process.env.REDIS_URL, disableOfflineQueue: true })
  : null;
cache?.on("error", () => console.warn("Cache offline"));
export async function init() {
  await db.initialize();
  if (cache)
    void cache.connect().catch(() => console.warn("Cache unavailable"));
}
export const canonicalKey = (c: object) =>
  JSON.stringify(
    Object.entries(c)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => [k, Array.isArray(v) ? [...v].sort() : v])
      .sort(([a], [b]) => (a! < b! ? -1 : 1)),
  );
@Injectable()
export class Ledger {
  async events(id: string) {
    return db
      .getRepository(Decision)
      .find({ where: { hearing: id }, order: { version: "ASC" } });
  }
  async head(id: string) {
    return (
      (await db.getRepository(Hearing).findOneBy({ id }))?.state ?? opening()
    );
  }
  async read(id: string, cut?: number) {
    const head = await this.head(id);
    if (cut === undefined) return view(head); // live reads come from the database
    if (!Number.isInteger(cut) || cut < 0 || cut > head.version)
      throw new BadRequestException("Unknown version");
    // Only immutable historical views are cached, so no invalidation race exists.
    const k = "hearing:" + id + "@" + cut;
    const cached = cache?.isReady ? await cache.get(k).catch(() => null) : null;
    if (cached) {
      hits.inc({ result: "hit" });
      return JSON.parse(cached);
    }
    hits.inc({ result: "miss" });
    const row = await db
      .getRepository(Decision)
      .findOneBy({ hearing: id, version: cut });
    const data = view(row?.snapshot ?? opening());
    if (cache?.isReady)
      await cache.set(k, JSON.stringify(data), { EX: 300 }).catch(() => null);
    return data;
  }
  // Lock order: advisory lock on the hearing, then its head row. Waits are
  // bounded to 3 s; serialisation, deadlock and lock timeouts retry 3 times.
  async apply(id: string, c: Command, actor: string) {
    const { span, traceparent } = start("ledger.apply", current.getStore(), {
      "postmark.hearing": id,
      "postmark.key": c.key,
    });
    try {
      const result = await current.run(traceparent ?? "", () =>
        this.commit(id, c, actor, span),
      );
      return result;
    } finally {
      span.end();
    }
  }
  private async commit(
    id: string,
    c: Command,
    actor: string,
    span: ReturnType<typeof start>["span"],
  ) {
    const stop = waits.startTimer();
    const work = async (manager: EntityManager) => {
      if (url) {
        await manager.query("SET LOCAL lock_timeout = '3s'");
        await manager.query("SELECT pg_advisory_xact_lock(hashtext($1))", [id]);
      }
      const receipts = manager.getRepository(Receipt);
      const prior = await receipts.findOneBy({ hearing: id, key: c.key });
      if (prior) {
        if (
          prior.actor !== actor ||
          canonicalKey(prior.command) !== canonicalKey(c)
        )
          throw new ConflictException("Key taken");
        // The original response, even after later decisions.
        const original = prior.response.bits
          ? prior.response
          : view(prior.response);
        return { response: original, replayed: true };
      }
      const heads = manager.getRepository(Hearing);
      let hearing = await heads.findOne({
        where: { id },
        ...(url ? { lock: { mode: "pessimistic_write" as const } } : {}),
      });
      if (!hearing) hearing = heads.create({ id, state: opening() });
      hearing.state = decide(hearing.state, c, actor);
      const version = hearing.state.version;
      const response = view(hearing.state);
      const at = new Date().toISOString();
      await heads.save(hearing);
      await manager.getRepository(Decision).insert({
        hearing: id,
        version,
        key: c.key,
        actor,
        command: c,
        snapshot: hearing.state,
        at,
      });
      await receipts.insert({
        hearing: id,
        key: c.key,
        actor,
        command: c,
        response,
        at,
      } as any);
      await manager.insert(Dispatch, {
        uid: id + ":" + version,
        hearing: id,
        version,
        sent: false,
        trace: current.getStore() ?? null,
      });
      return { response, replayed: false };
    };
    for (let attempt = 1; ; attempt++)
      try {
        const done = await atomically(work);
        stop();
        span.setAttribute("postmark.replayed", done.replayed);
        if (!done.replayed) commits.inc({ action: c.action });
        return done.response;
      } catch (e: any) {
        const code = e?.driverError?.code ?? e?.code;
        if (!["40001", "40P01", "55P03"].includes(code)) throw e;
        if (attempt >= 3)
          throw new ServiceUnavailableException("Hearing is busy; retry");
      }
  }
}
