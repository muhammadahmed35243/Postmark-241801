// Integration against a real PostgreSQL server and two API replicas.
const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs");
const { Client } = require("pg");
const h = require("./support/harness.cjs");
const { migrate } = require("../scripts/migrate.cjs");

let pg, url, east, west, proxy, sql, clerk, inspector, judge, mod;
const save = (name, data) => {
  fs.mkdirSync("evidence/service", { recursive: true });
  fs.writeFileSync(
    "evidence/service/" + name,
    typeof data === "string" ? data : JSON.stringify(data, null, 2),
  );
};
const send = (api, id, token, body) =>
  h.call(api.base, "api/hearing/" + id, token, body);
const count = async (table, id) =>
  Number(
    (await sql.query(`SELECT count(*) FROM ${table} WHERE hearing=$1`, [id]))
      .rows[0].count,
  );
const open = (key, start = 0) => ({ key, version: 0, action: "open", start });
const deliver = (key, version, letter) => ({
  key,
  version,
  action: "deliver",
  letter,
});

test.before(
  async () => {
    pg = await h.startPostgres();
    url = await pg.create("postmark");
    await migrate(url);
    const env = { DATABASE_URL: url, PRESS: "none" };
    [east, west] = await Promise.all([h.startApi(env), h.startApi(env)]);
    proxy = await h.startProxy([east, west]);
    sql = new Client({ connectionString: url });
    await sql.connect();
    clerk = (await h.login(east.base, "clerk")).token;
    inspector = (await h.login(east.base, "inspector")).token;
    judge = (await h.login(west.base, "judge")).token;
    process.env.DATABASE_URL = url;
    mod = {
      store: require("../dist/store"),
      jobs: require("../dist/jobs"),
      press: require("../dist/press"),
      hearing: require("../dist/hearing"),
      mail: require("../dist/mail"),
      reconcile: require("../scripts/reconcile.cjs"),
    };
    await mod.store.init();
  },
  { timeout: 90000 },
);
test.after(async () => {
  await mod?.store.db.destroy();
  await sql?.end();
  await proxy?.stop();
  await east?.stop();
  await west?.stop();
  h.stopAll();
  await pg?.stop();
});

test("two replicas initialise one unused hearing: one decision", async () => {
  const [a, b] = await Promise.all([
    send(east, "race0", clerk, open("k-east", 0)),
    send(west, "race0", clerk, open("k-west", 1)),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [201, 409]);
  for (const table of ["decision", "receipt", "dispatch"])
    assert.equal(await count(table, "race0"), 1, table);
  const isolation = (await sql.query("SHOW transaction_isolation")).rows[0];
  save("race-version-zero.json", {
    isolation: isolation.transaction_isolation,
    locks: ["pg_advisory_xact_lock(hashtext(id))", "head row FOR UPDATE"],
    order: "the transaction granted the advisory lock first wins",
    east: a,
    west: b,
  });
});
test("competing decisions at one version advance it once", async () => {
  await send(east, "race2", clerk, open("o"));
  const [a, b] = await Promise.all([
    send(east, "race2", clerk, deliver("x", 1, "BELL")),
    send(west, "race2", clerk, deliver("y", 1, "VOID")),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [201, 409]);
  assert.equal(await count("decision", "race2"), 2);
  assert.equal(await count("dispatch", "race2"), 2);
});
test("lost reply: retry on the other replica returns the receipt", async () => {
  proxy.state.active = 0;
  await send(proxy, "lost", clerk, open("o"));
  const command = deliver("the-lost-one", 1, "BELL");
  proxy.state.lose = true;
  await assert.rejects(send(proxy, "lost", clerk, command));
  const second = await send(west, "lost", clerk, deliver("second", 2, "VOID"));
  assert.equal(second.status, 201);
  proxy.state.active = 1;
  const retry = await send(proxy, "lost", clerk, command);
  assert.equal(retry.status, 201);
  assert.equal(retry.body.version, 2);
  const receipt = (
    await sql.query("SELECT * FROM receipt WHERE hearing='lost' AND key=$1", [
      command.key,
    ])
  ).rows[0];
  assert.deepEqual(JSON.parse(receipt.response), retry.body);
  const head = await send(east, "lost", clerk);
  assert.equal(head.body.version, 3);
  assert.equal(await count("decision", "lost"), 3);
  save("lost-reply.json", {
    originalReceipt: receipt,
    retryResponse: retry.body,
    currentHead: head.body,
  });
});
test("a held hearing does not block an unrelated one", async () => {
  const holder = new Client({ connectionString: url });
  await holder.connect();
  await holder.query("BEGIN");
  await holder.query("SELECT pg_advisory_xact_lock(hashtext('held'))");
  const started = Date.now();
  const blocked = send(east, "held", clerk, open("o"));
  const free = await send(west, "free", clerk, open("o"));
  const freeMs = Date.now() - started;
  assert.equal(free.status, 201);
  assert.ok(freeMs < 2500);
  const waited = await blocked;
  assert.equal(waited.status, 503);
  assert.equal(await count("decision", "held"), 0);
  save("unrelated-hearings.json", {
    unrelatedMs: freeMs,
    blockedMs: Date.now() - started,
    blockedStatus: waited.status,
  });
  await holder.query("ROLLBACK");
  await holder.end();
});
test("role, payload and session errors are distinct", async () => {
  assert.equal((await send(east, "err", judge, open("a"))).status, 403);
  assert.equal(
    (await send(east, "err", clerk, { ...open("a"), actor: "judge" })).status,
    400,
  );
  assert.equal(
    (await send(east, "err", clerk, { ...open("a"), letter: "BELL" })).status,
    400,
  );
  const bad = await send(east, "err", "nonsense", open("a"));
  assert.equal(bad.status, 401);
  assert.ok(bad.body.requestId && bad.body.node);
  assert.equal(await count("decision", "err"), 0);
});
test("simultaneous renewal: exactly one wins", async () => {
  const s = await h.login(east.base, "clerk");
  const both = await Promise.all(
    [east, west].map((api) =>
      h.call(api.base, "refresh", null, { refresh: s.refresh }),
    ),
  );
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 401]);
});
test("sign-out on one replica reaches the other", async () => {
  const s = await h.login(east.base, "clerk");
  assert.equal((await send(west, "free", s.token)).status, 200);
  await h.call(east.base, "logout", null, { refresh: s.refresh });
  assert.equal((await send(west, "free", s.token)).status, 401);
});
test("upgrading a database with a published hearing keeps retries", async () => {
  const old = await pg.create("legacy");
  await migrate(old, "001_initial.sql");
  const c = new Client({ connectionString: old });
  await c.connect();
  const { opening, decide } = mod.hearing;
  const state = decide(
    opening(),
    { key: "legacy-key", version: 0, action: "open", start: 0 },
    "clerk",
  );
  await c.query("INSERT INTO hearing VALUES ('old', $1)", [
    JSON.stringify(state),
  ]);
  await c.query(
    `INSERT INTO decision(hearing,version,actor,key,command,snapshot,"at") VALUES ('old',1,'clerk','legacy-key',$1,$2,'then')`,
    [JSON.stringify(open("legacy-key")), JSON.stringify(state)],
  );
  assert.deepEqual(await migrate(old), ["002_service.sql", "003_trace.sql"]);
  const api = await h.startApi({ DATABASE_URL: old, PRESS: "none" });
  const token = (await h.login(api.base, "clerk")).token;
  const retry = await send(api, "old", token, open("legacy-key"));
  assert.equal(retry.status, 201);
  assert.equal(retry.body.bits, "00000000");
  await api.stop();
  await c.end();
});
test("bulletins: one per dispatch, contiguous prefix only", async () => {
  await send(east, "press", clerk, open("o"));
  await send(east, "press", clerk, deliver("d1", 1, "BELL"));
  await send(east, "press", clerk, deliver("d2", 2, "VOID"));
  assert.equal(await mod.press.publish("press:3"), "stored");
  let e = await mod.press.edition("press");
  assert.deepEqual(
    [e.highestStored, e.highestContiguous, e.oldestGap],
    [3, 0, 1],
  );
  assert.equal(await mod.press.publish("press:1"), "stored");
  assert.equal(await mod.press.publish("press:1"), "duplicate");
  assert.equal(await mod.press.publish("press:2"), "stored");
  assert.equal(await mod.press.publish("nothing:9"), "unknown");
  e = await mod.press.edition("press");
  assert.deepEqual([e.highestContiguous, e.oldestGap], [3, null]);
  assert.equal(await count("bulletin", "press"), 3);
  save("publication.json", e);
});
test("reconciliation finds gaps and repeats, and rebuilds", async () => {
  let report = await mod.reconcile.reconcile(false);
  const press = report.find((r) => r.hearing === "press");
  assert.deepEqual(press.skipped, []);
  assert.deepEqual(press.repeatedDeliveries, [{ version: 1, deliveries: 2 }]);
  assert.ok(report.find((r) => r.hearing === "lost").skipped.length === 3);
  save("reconcile-before.json", report);
  report = await mod.reconcile.reconcile(true);
  assert.ok(report.every((r) => !r.skipped.length && !r.mismatched.length));
  assert.ok(report.every((r) => r.replayDivergence === null));
  save("reconcile-after-rebuild.json", report);
});
test("restore into an empty database and replay every word", async () => {
  const restored = await pg.create("restored");
  await migrate(restored);
  const c = new Client({ connectionString: restored });
  await c.connect();
  const rows = {};
  for (const table of ["hearing", "decision", "receipt", "dispatch"]) {
    rows[table] = (await sql.query(`SELECT * FROM ${table}`)).rows;
    for (const row of rows[table]) {
      const names = Object.keys(row);
      await c.query(
        `INSERT INTO ${table} (${names.map((n) => `"${n}"`).join()}) VALUES (${names.map((_, i) => "$" + (i + 1)).join()})`,
        Object.values(row),
      );
    }
  }
  const events = (
    await c.query(
      "SELECT * FROM decision WHERE hearing='lost' ORDER BY version",
    )
  ).rows.map((r) => ({
    ...r,
    command: JSON.parse(r.command),
    snapshot: JSON.parse(r.snapshot),
  }));
  assert.equal(mod.reconcile.replay(events), null);
  const broken = structuredClone(events);
  broken[1].snapshot.trace[1] = "00000010";
  const divergence = mod.reconcile.replay(broken);
  assert.equal(divergence.version, 2);
  save("restore-replay.json", {
    rows: Object.fromEntries(
      Object.entries(rows).map(([k, v]) => [k, v.length]),
    ),
    replayDivergence: null,
    tamperedCopyDivergesAt: divergence,
  });
  await c.end();
});
test("paused worker cannot write after its replacement", async () => {
  const { jobs } = mod;
  const { id } = await jobs.submit("clerk", {});
  const a = await jobs.claim("worker-a", 10);
  await new Promise((r) => setTimeout(r, 30));
  const b = await jobs.claim("worker-b", 5000);
  assert.equal(b.fence, a.fence + 1);
  const first = await jobs.advance(id, "worker-b", b.fence, 0, 32);
  const stale = await jobs.advance(id, "worker-a", a.fence, 0, 64);
  assert.equal(first.accepted, true);
  assert.deepEqual(stale, { accepted: false, reason: "stale fencing token" });
  const repeat = await jobs.advance(id, "worker-b", b.fence, 0, 32);
  assert.equal(repeat.reason, "position already advanced");
  const partial = await jobs.status(id);
  assert.notEqual(partial.claim, "proved optimum");
  let from = first.cursor;
  for (;;) {
    const step = await jobs.advance(id, "worker-b", b.fence, from, 64);
    if (step.done) break;
    from = step.cursor;
  }
  assert.equal(await jobs.cancel(id), "done"); // completion wins
  const done = await jobs.status(id);
  assert.deepEqual([done.best.ids, done.claim], [["A", "D"], "proved optimum"]);
  save("fencing.json", {
    leaseA: a,
    leaseB: b,
    acceptedFromB: first,
    refusedFromA: stale,
    refusedRepeat: repeat,
    partial,
    final: done,
  });
});
test("a cancelled job refuses further progress", async () => {
  const { jobs } = mod;
  const { id } = await jobs.submit("clerk", { immune: ["A"] });
  const lease = await jobs.claim("w", 5000);
  assert.equal(await jobs.cancel(id), "cancelled");
  const step = await jobs.advance(id, "w", lease.fence, 0);
  assert.equal(step.reason, "job is cancelled");
});
test("historical read over 10,000 journal entries uses the index", async () => {
  const { opening, decide } = mod.hearing;
  const rows = [],
    heads = [];
  for (let n = 0; rows.length < 10500; n++) {
    let state = opening();
    const step = (command, actor) => {
      state = decide(state, { ...command, version: state.version }, actor);
      rows.push([
        "syn" + n,
        state.version,
        actor,
        "k" + state.version,
        JSON.stringify(command),
        JSON.stringify(state),
        "synthetic",
      ]);
    };
    step({ action: "open", start: n % 3 }, "clerk");
    let view = mod.hearing.view(state);
    while (!view.terminal && state.trace.length < 8) {
      step({ action: "deliver", letter: view.enabled[0] }, "clerk");
      view = mod.hearing.view(state);
    }
    step({ action: "seal" }, "inspector");
    step({ action: "publish" }, "judge");
    heads.push(["syn" + n, JSON.stringify(state)]);
  }
  await sql.query(
    "INSERT INTO hearing SELECT * FROM unnest($1::text[], $2::text[])",
    [heads.map((r) => r[0]), heads.map((r) => r[1])],
  );
  await sql.query(
    `INSERT INTO decision(hearing,version,actor,key,command,snapshot,"at")
     SELECT * FROM unnest($1::text[],$2::int[],$3::text[],$4::text[],$5::text[],$6::text[],$7::text[])`,
    [0, 1, 2, 3, 4, 5, 6].map((i) => rows.map((r) => r[i])),
  );
  await sql.query("ANALYZE decision");
  const plan = (
    await sql.query(
      "EXPLAIN (ANALYZE, BUFFERS) SELECT snapshot FROM decision WHERE hearing='syn900' AND version=2",
    )
  ).rows
    .map((r) => r["QUERY PLAN"])
    .join("\n");
  assert.match(plan, /Index/);
  save(
    "query-plan.txt",
    `${rows.length} synthetic entries, each history produced by decide() so it is legal.\n` +
      `Two unique indexes (hearing,version) and (hearing,key) are maintained on every insert.\n\n${plan}\n`,
  );
});
test("annotation identity cannot be reused for another payload or actor", async () => {
  const note = { tag: "t1", op: "add", version: 0, text: "Check", seen: [] };
  const post = (token, body) =>
    h.call(east.base, "api/hearing/notes/notes", token, body);
  assert.equal((await post(inspector, note)).status, 201);
  assert.equal((await post(inspector, note)).status, 201);
  assert.equal((await post(inspector, { ...note, text: "Other" })).status, 409);
  assert.equal((await post(clerk, note)).status, 409);
});
test("passwords and tokens never reach the logs", () => {
  for (const secret of ["clerk-local", "judge-local", clerk, judge])
    assert.ok(!(east.log() + west.log()).includes(secret));
});
test("oversized imports and excess analysis are refused", async () => {
  const big = await h.call(east.base, "api/revisions", clerk, {
    source: "x".repeat(200000),
  });
  assert.equal(big.status, 413);
  let last = 0;
  for (let i = 0; i < 125 && last !== 429; i++)
    last = (await h.call(east.base, "api/hearing/free/analysis", judge)).status;
  assert.equal(last, 429);
});
