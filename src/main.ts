import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import {
  ValidationPipe,
  Catch,
  ExceptionFilter,
  ArgumentsHost,
  HttpException,
} from "@nestjs/common";
import { static as files, Request, Response, NextFunction } from "express";
import { randomUUID, randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { collectDefaultMetrics, Histogram, Gauge } from "prom-client";
import { init, db, url } from "./store";
import { Dispatch } from "./mail";
import { publish } from "./press";
import { run } from "./jobs";
import { App } from "./api";

const latency = new Histogram({
  name: "postmark_http_seconds",
  help: "HTTP latency",
  labelNames: ["method", "status"],
  buckets: [0.005, 0.02, 0.05, 0.1, 0.25, 0.5, 1, 2, 5],
});
collectDefaultMetrics();
// decisions that have no bulletin yet, and the age of the oldest of them
const pending = new Gauge({
  name: "postmark_publication_pending",
  help: "Decisions awaiting a bulletin",
  async collect() {
    const [row] = await db.query(
      'SELECT count(*) AS n, min(d."at") AS oldest FROM decision d LEFT JOIN bulletin b ON b.hearing = d.hearing AND b.version = d.version WHERE b.uid IS NULL',
    );
    this.set(Number(row.n));
    oldest.set(row.oldest ? (Date.now() - Date.parse(row.oldest)) / 1000 : 0);
  },
});
const oldest = new Gauge({
  name: "postmark_publication_oldest_seconds",
  help: "Age of the oldest decision without a bulletin",
});
void pending;

// Structured diagnostics with the request identifier and handling instance.
@Catch()
class Problems implements ExceptionFilter {
  catch(e: any, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    if (res.headersSent) return void res.end();
    const status =
      e instanceof HttpException ? e.getStatus() : (e?.status ?? 500);
    const detail: any = e instanceof HttpException ? e.getResponse() : e;
    if (status >= 500)
      console.error(
        JSON.stringify({ error: String(e?.message ?? e).slice(0, 300) }),
      );
    res.status(status).json({
      statusCode: status,
      message:
        status >= 500 && !(e instanceof HttpException)
          ? "Internal error"
          : (detail?.message ?? detail),
      requestId: res.getHeader("X-Request-Id"),
      node: hostname(),
    });
  }
}
// Local profile without Redis: the API process also prints and runs jobs.
function inlinePress() {
  let busy = false;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const repo = db.getRepository(Dispatch);
      for (const row of await repo.find({ where: { sent: false }, take: 40 })) {
        await publish(row.uid);
        await repo.update(row.uid, { sent: true });
      }
      await run("inline-" + process.pid);
    } catch (e) {
      console.warn("inline press:", (e as Error).message);
    } finally {
      busy = false;
    }
  }, 400).unref();
}
import { start, Tracing } from "./trace";
async function main() {
  await init();
  const app = await NestFactory.create(App);
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  );
  app.useGlobalFilters(new Problems());
  app.useGlobalInterceptors(new Tracing());
  app.use((req: Request, res: Response, next: NextFunction) => {
    const request = randomUUID(),
      stop = latency.startTimer();
    const trace =
      /^00-([0-9a-f]{32})-/.exec(String(req.headers.traceparent))?.[1] ??
      randomBytes(16).toString("hex");
    const server = start(
      "HTTP " + req.method,
      String(
        req.headers.traceparent ??
          `00-${trace}-${randomBytes(8).toString("hex")}-01`,
      ),
      {
        "http.path": req.path,
        "postmark.request": request,
      },
    );
    (req as any).traceparent = server.traceparent;
    res.setHeader("X-Request-Id", request);
    res.setHeader("X-Trace-Id", trace);
    res.setHeader("X-Node", hostname());
    res.setHeader("X-Release", process.env.RELEASE || "unreleased");
    res.on("finish", () => {
      server.span.setAttribute("http.status", res.statusCode);
      server.span.end();
      const seconds = stop({
        method: req.method,
        status: String(res.statusCode),
      });
      // no headers or bodies: credentials never reach the log
      console.log(
        JSON.stringify({
          request,
          trace,
          node: hostname(),
          release: process.env.RELEASE || "unreleased",
          method: req.method,
          path: req.path,
          status: res.statusCode,
          seconds,
        }),
      );
    });
    next();
  });
  app.use(files("public"));
  if (process.env.PRESS === "inline" || (!url && !process.env.REDIS_URL))
    inlinePress();
  await app.listen(
    Number(process.env.PORT || 3000),
    process.env.HOST || "127.0.0.1",
  );
}
void main();
