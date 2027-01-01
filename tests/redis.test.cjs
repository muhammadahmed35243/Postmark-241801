// Redis Streams, two press workers, recovery drills and the read cache, against
// real Redis and PostgreSQL servers. Set REDIS_SERVER to the redis-server binary.
const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path");
const { spawn } = require("node:child_process");
const h = require("./support/harness.cjs");
const { migrate } = require("../scripts/migrate.cjs");
const { redrive } = require("../scripts/redrive.cjs");

const binary = process.env.REDIS_SERVER;
const skip = binary ? false : "set REDIS_SERVER to run the Redis tests";
const STREAM = "postmark:dispatch";
const workers = new Set();
let server, pg, url, redisUrl, redis, api, other, clerk, mod, dir;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, what, ms = 20000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    const value = await check();
    if (value) return value;
  }
  throw Error("timed out: " + what);
}
const save = (name, data) => {
  fs.mkdirSync("evidence/redis", { recursive: true });
  fs.writeFileSync(
    "evidence/redis/" + name,
    JSON.stringify(data, null, 2) + "\n",
  );
};
function worker(env = {}) {
  const child = spawn(process.execPath, ["dist/worker.js"], {
    cwd: h.root,
    env: {
      ...process.env,
      DATABASE_URL: url,
      REDIS_URL: redisUrl,
      CLAIM_AFTER_MS: "600",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  workers.add(child);
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const exited = new Promise((r) => child.once("exit", r));
  return {
    exited,
    lines: () =>
      out
        .split("\n")
        .filter((l) => l.startsWith("{"))
        .map((l) => JSON.parse(l)),
    stop: () => {
      child.kill();
      return exited;
    },
  };
}
const send = (id, body, base = api.base) =>
  h.call(base, "api/hearing/" + id, clerk, body);
const decide = async (id) => {
  const opened = await send(id, {
    key: id + "-o",
    version: 0,
    action: "open",
    start: 0,
  });
  assert.equal(opened.status, 201);
  const moved = await send(id, {
    key: id + "-b",
    version: 1,
    action: "deliver",
    letter: "BELL",
  });
  assert.equal(moved.status, 201);
};
const bulletins = (id) =>
  mod.store.db
    .getRepository(mod.mail.Bulletin)
    .find({ where: { hearing: id }, order: { version: "ASC" } });
const printed = (id, n) =>
  until(
    async () => (await bulletins(id)).length === n,
    id + " printed " + n + " bulletins",
  );
const prefix = async (id) => {
  const { bulletins: _, ...rest } = await mod.press.edition(id);
  return rest;
};
const pending = async () => (await redis.xPending(STREAM, "press")).pending;

test.before(
  async () => {
    if (skip) return;
    dir = h.temp("redis-");
    const port = await h.freePort();
    server = spawn(
      binary,
      ["--port", String(port), "--bind", "127.0.0.1", "--save", ""],
      { cwd: dir, stdio: "ignore" },
    );
    redisUrl = "redis://127.0.0.1:" + port;
    const { createClient } = require("redis");
    redis = createClient({ url: redisUrl });
    redis.on("error", () => {});
    await redis.connect();
    pg = await h.startPostgres();
    url = await pg.create("press");
    await migrate(url);
    const env = { DATABASE_URL: url, REDIS_URL: redisUrl };
    [api, other] = await Promise.all([h.startApi(env), h.startApi(env)]);
    clerk = (await h.login(api.base, "clerk")).token;
    process.env.DATABASE_URL = url;
    mod = {
      store: require("../dist/store"),
      press: require("../dist/press"),
      mail: require("../dist/mail"),
      reconcile: require("../scripts/reconcile.cjs"),
    };
    await mod.store.db.initialize();
  },
  { timeout: 90000 },
);
test.after(async () => {
  workers.forEach((w) => w.kill());
  if (skip) return;
  await mod?.store.db.destroy();
  await api?.stop();
  await other?.stop();
  h.stopAll();
  await redis?.quit().catch(() => {});
  server?.kill();
  await pg?.stop();
});

test(
  "relay stopped after publishing: repeated entry, one bulletin",
  {
    skip,
  },
  async () => {
    await decide("relay-drill");
    const first = worker({ WORKER_FAULT: "relay-after-publish" });
    await first.exited;
    const unsent = await mod.store.db
      .getRepository(mod.mail.Dispatch)
      .findBy({ hearing: "relay-drill" });
    const offsetsBefore = await redis.xRange(STREAM, "-", "+");
    assert.equal(offsetsBefore.length, 1);
    assert.ok(unsent.every((d) => !d.sent));
    const second = worker();
    await printed("relay-drill", 2);
    await until(async () => (await pending()) === 0, "all acknowledged");
    const rows = await bulletins("relay-drill");
    assert.ok(rows.some((r) => r.deliveries === 2));
    save("relay-interrupted.json", {
      requests: ["open (version 0)", "deliver BELL (version 1)"],
      dispatchBeforeRestart: unsent,
      offsetsBeforeRestart: offsetsBefore,
      offsetsAfter: await redis.xRange(STREAM, "-", "+"),
      workerLog: [...first.lines(), ...second.lines()],
      rows: rows.map((r) => ({ uid: r.uid, deliveries: r.deliveries })),
      publicPrefix: await prefix("relay-drill"),
    });
    await second.stop();
  },
);

test(
  "worker stopped after commit, before acknowledgement",
  {
    skip,
  },
  async () => {
    await decide("ack-drill");
    const first = worker({ WORKER_FAULT: "after-commit" });
    await first.exited;
    const left = await pending();
    assert.ok(left >= 1);
    const committed = (await bulletins("ack-drill")).length;
    assert.equal(committed, 1);
    const second = worker();
    await printed("ack-drill", 2);
    await until(
      async () => (await pending()) === 0,
      "claimed and acknowledged",
    );
    const rows = await bulletins("ack-drill");
    assert.equal(rows.length, 2);
    save("worker-interrupted.json", {
      requests: ["open (version 0)", "deliver BELL (version 1)"],
      pendingAfterCrash: left,
      bulletinsAfterCrash: committed,
      workerLog: [...first.lines(), ...second.lines()],
      rows: rows.map((r) => ({ uid: r.uid, deliveries: r.deliveries })),
      publicPrefix: await prefix("ack-drill"),
    });
    await second.stop();
  },
);

test(
  "rival printers: the paused first consumer resumes harmlessly",
  {
    skip,
  },
  async () => {
    const release = path.join(dir, "resume");
    await decide("rival");
    const first = worker({
      WORKER_FAULT: "pause-before-publish",
      PAUSE_FILE: release,
    });
    const held = await until(
      () => first.lines().find((l) => l.step === "paused"),
      "first consumer paused",
    );
    const second = worker();
    await printed("rival", 2);
    await until(async () => (await pending()) === 0, "second acknowledged");
    fs.writeFileSync(release, "");
    const late = await until(
      () => first.lines().find((l) => l.offset === held.offset && l.outcome),
      "first consumer resumed",
    );
    assert.equal(late.outcome, "duplicate");
    assert.equal(late.acked, 0);
    assert.equal((await bulletins("rival")).length, 2);
    save("rival-printers.json", {
      paused: held,
      takeover: second.lines().filter((l) => l.outcome),
      resumed: late,
      rows: (await bulletins("rival")).map((r) => ({
        uid: r.uid,
        deliveries: r.deliveries,
      })),
    });
    await first.stop();
    await second.stop();
  },
);

test(
  "two workers; malformed and failing entries are quarantined",
  {
    skip,
  },
  async () => {
    await redis.xAdd(STREAM, "*", { junk: "training message" });
    await redis.xAdd(STREAM, "*", { uid: "nowhere:1" });
    // a dispatch with no journal entry fails on every attempt
    await mod.store.db
      .getRepository(mod.mail.Dispatch)
      .insert({ uid: "ghost:1", hearing: "ghost", version: 1, sent: false });
    const pair = [worker(), worker()];
    await decide("after-junk");
    await printed("after-junk", 2);
    const held = await until(
      async () => {
        const rows = await redrive(redisUrl);
        return rows.length === 3 && rows;
      },
      "three quarantined",
      30000,
    );
    assert.ok(
      held.some((r) => r.reason === "retry limit" && r.uid === "ghost:1"),
    );
    const again = await redrive(redisUrl, "nowhere:1");
    assert.equal(again.redriven, 1);
    await until(
      async () => (await redrive(redisUrl)).length === 3,
      "redriven entry quarantined again under the same identity",
    );
    save("quarantine.json", {
      claimAfterMs: 600,
      productionClaimAfterMs: 30000,
      retryLimit: 5,
      quarantine: held,
      redrive: again,
      validLaterMessages: await prefix("after-junk"),
      workerLog: pair.flatMap((w) => w.lines()),
    });
    await mod.store.db
      .getRepository(mod.mail.Dispatch)
      .delete({ uid: "ghost:1" });
    await Promise.all(pair.map((w) => w.stop()));
  },
);

test(
  "all Redis data lost: the edition is rebuilt from PostgreSQL",
  {
    skip,
  },
  async () => {
    const running = worker();
    await decide("before-loss");
    await printed("before-loss", 2);
    const original = (await bulletins("before-loss")).map((b) => b.summary);
    await redis.flushAll();
    await decide("after-loss"); // the running worker recreates its group
    await printed("after-loss", 2);
    await mod.store.db
      .getRepository(mod.mail.Bulletin)
      .delete({ hearing: "before-loss" });
    const report = await mod.reconcile.reconcile(true);
    const row = report.find((r) => r.hearing === "before-loss");
    assert.deepEqual(row.skipped, []);
    assert.deepEqual(row.mismatched, []);
    assert.equal(row.replayDivergence, null);
    assert.deepEqual(
      (await bulletins("before-loss")).map((b) => b.summary),
      original,
    );
    save("redis-lost.json", { reconcile: row, identical: true });
    await running.stop();
  },
);

test(
  "history is cached in Redis and agrees with PostgreSQL",
  {
    skip,
  },
  async () => {
    await decide("cache");
    const read = (base, cut) =>
      h.call(
        base,
        "api/hearing/cache" + (cut === undefined ? "" : "?at=" + cut),
        clerk,
      );
    const times = [];
    const timed = async (label, base, cut) => {
      const start = performance.now();
      const r = await read(base, cut);
      times.push({ label, ms: +(performance.now() - start).toFixed(2) });
      assert.equal(r.status, 200);
      return r.body;
    };
    const cold = await timed("cold history", api.base, 1);
    const keys = await redis.keys("hearing:cache@*");
    const warm = await timed("warm history, other replica", other.base, 1);
    assert.deepEqual(warm, cold);
    const live = await timed("post-commit live", other.base);
    assert.equal(live.version, 2);
    assert.deepEqual(keys, ["hearing:cache@1"]);
    const ttl = await redis.ttl(keys[0]);
    assert.ok(ttl > 0 && ttl <= 300);
    save("cache.json", {
      keys,
      ttlSeconds: ttl,
      rule: "only immutable historical views are cached; live reads use PostgreSQL",
      reads: times,
    });
  },
);

test(
  "one trace runs from the request to the bulletin; a retry is linked",
  {
    skip,
  },
  async () => {
    const { collector } = require("../scripts/trace-collector.cjs");
    const sink = collector();
    sink.server.unref(); // a failure must not hold the run open
    const port = await h.freePort();
    await new Promise((r) => sink.server.listen(port, "127.0.0.1", r));
    const otel = { OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:" + port };
    const traced = await h.startApi({
      DATABASE_URL: url,
      REDIS_URL: redisUrl,
      OTEL_SERVICE_NAME: "api",
      ...otel,
    });
    const press = worker({ OTEL_SERVICE_NAME: "press", ...otel });
    const id = "traced",
      traceId = "4bf92f3577b34da6a3ce929d0e0e4736";
    const post = () =>
      fetch(traced.base + "/api/hearing/" + id, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + clerk,
          traceparent: "00-" + traceId + "-00f067aa0ba902b7-01",
        },
        body: JSON.stringify({
          key: "traced-o",
          version: 0,
          action: "open",
          start: 0,
        }),
      });
    assert.equal((await post()).status, 201);
    assert.equal((await post()).status, 201); // exact retry
    await printed(id, 1);
    const mine = () => sink.spans.filter((s) => s.traceId === traceId);
    await until(
      () => mine().some((s) => s.name === "press.publish"),
      "press span exported",
    );
    await until(
      () => mine().filter((s) => s.name === "ledger.apply").length === 2,
      "both ledger spans exported",
    );
    const replayed = mine()
      .filter((s) => s.name === "ledger.apply")
      .map((s) => s.attributes["postmark.replayed"]);
    assert.deepEqual(replayed.sort(), [false, true]);
    assert.ok(mine().some((s) => s.name === "relay"));
    const [row] = await bulletins(id);
    assert.ok(row.trace.includes(traceId));
    assert.equal(
      await mod.store.db.getRepository(mod.store.Decision).countBy({
        hearing: id,
      }),
      1,
    );
    save("trace.json", { traceId, bulletinTrace: row.trace, spans: mine() });
    fs.writeFileSync("evidence/redis/trace-viewer.html", sink.page());
    await press.stop();
    await traced.stop();
    sink.server.closeAllConnections();
    sink.server.close();
  },
);
