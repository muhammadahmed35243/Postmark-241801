// Seeded workload: 100 warm-up reads, then 1,200 measured requests from 24
// clients. One healthy run and one run that loses a replica, then the press.
//   npm run build && node scripts/experiment.cjs
const fs = require("node:fs");
const os = require("node:os");
const http = require("node:http");
const { spawn } = require("node:child_process");
const { Client } = require("pg");
const h = require("../tests/support/harness.cjs");
const { migrate } = require("./migrate.cjs");
const SEED = 20270101;
const THINK_MS = 150; // pause between one client's requests
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// round robin with failover, standing in for the NGINX entry point
async function balancer(replicas) {
  let turn = 0;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const attempt = (tries) => {
        const alive = replicas.filter((r) => r.up);
        const target = alive[turn++ % alive.length];
        const up = http.request(
          {
            host: "127.0.0.1",
            port: target.api.port,
            method: req.method,
            path: req.url,
            headers: req.headers,
          },
          (a) => {
            res.writeHead(a.statusCode, a.headers);
            a.pipe(res);
          },
        );
        up.on("error", (e) => {
          if (e.code === "ECONNREFUSED" && tries < 2) return attempt(tries + 1);
          res.destroy();
        });
        up.end(Buffer.concat(chunks));
      };
      attempt(0);
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    base: "http://127.0.0.1:" + server.address().port,
    stop: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
function startPress(url, printed) {
  const child = spawn(process.execPath, ["scripts/press-poll.cjs"], {
    cwd: h.root,
    env: { ...process.env, DATABASE_URL: url },
    stdio: ["ignore", "pipe", "inherit"],
  });
  let rest = "";
  child.stdout.on("data", (d) => {
    const lines = (rest + d).split("\n");
    rest = lines.pop();
    for (const line of lines) {
      const row = JSON.parse(line);
      if (!printed.has(row.uid)) printed.set(row.uid, row.at);
    }
  });
  return child;
}
function workload() {
  let seed = SEED;
  const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const items = [
    ...Array(200).fill("decision"),
    ...Array(100).fill("retry"),
    ...Array(100).fill("pinned"),
    ...Array(20).fill("job"),
    ...Array(780).fill("live"),
  ];
  for (let i = items.length - 1; i > 0; i--) {
    const j = rnd(i + 1);
    [items[i], items[j]] = [items[j], items[i]];
  }
  let decisions = 0;
  const made = [];
  return items.map((kind) => {
    if (kind === "decision") {
      made.push(++decisions);
      return { kind, n: decisions };
    }
    if (kind === "retry" && made.length)
      return { kind, n: made[rnd(made.length)] };
    if (kind === "retry") return { kind, n: 0 };
    return { kind, n: rnd(50) };
  });
}
async function once(pg, name, faults) {
  const url = await pg.create(name);
  await migrate(url);
  const env = { DATABASE_URL: url, PRESS: "none" };
  const replicas = await Promise.all(
    [0, 1].map(async () => ({ up: true, api: await h.startApi(env) })),
  );
  const proxy = await balancer(replicas);
  const printed = new Map();
  let press = startPress(url, printed);
  const clerk = (await h.login(proxy.base, "clerk")).token;
  const command = (n) => ({
    key: "w-key-" + n,
    version: 0,
    action: "open",
    start: n % 3,
  });
  for (let i = 0; i < 50; i++)
    await h.call(proxy.base, "api/hearing/seed-" + i, clerk, {
      key: "seed",
      version: 0,
      action: "open",
    });
  for (let i = 0; i < 100; i++)
    await h.call(proxy.base, "api/hearing/seed-" + (i % 50), clerk);
  const sql = new Client({ connectionString: url });
  await sql.connect();
  const backlog = [];
  const sampler = setInterval(async () => {
    const r = await sql
      .query("SELECT count(*) FROM dispatch WHERE sent = false")
      .catch(() => null);
    if (r) backlog.push({ at: Date.now(), pending: Number(r.rows[0].count) });
  }, 100);

  const items = workload();
  const raw = [],
    intervals = [],
    accepted = new Set();
  let next = 0;
  const mark = (event) =>
    intervals.push({ event, at: Date.now(), at_request: next });
  const inject = async (i) => {
    if (!faults) return;
    if (i === 200) {
      replicas[1].up = false;
      mark("replica B stopped");
      await replicas[1].api.stop();
    }
    if (i === 400) {
      replicas[1].api = await h.startApi(env);
      replicas[1].up = true;
      mark("replica B restored");
    }
    if (i === 700) {
      press.kill();
      mark("press stopped");
    }
    if (i === 1000) {
      press = startPress(url, printed);
      mark("press restored");
    }
  };
  const injections = [];
  const client = async () => {
    while (next < items.length) {
      const i = next++;
      injections.push(inject(i));
      await sleep(THINK_MS);
      const { kind, n } = items[i];
      const request = () => {
        if (kind === "live") return ["api/hearing/seed-" + n];
        if (kind === "pinned") return ["api/hearing/seed-" + n + "?at=1"];
        if (kind === "job") return ["api/jobs", {}];
        const id = n || 1;
        return ["api/hearing/w-" + id, command(id)];
      };
      const [path, body] = request();
      const started = performance.now();
      let status = 0,
        retriedAfterLoss = 0;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const res = await fetch(proxy.base + "/" + path, {
            method: body ? "POST" : "GET",
            headers: {
              "Content-Type": "application/json",
              Authorization: "Bearer " + clerk,
            },
            body: body && JSON.stringify(body),
            signal: AbortSignal.timeout(5000),
          });
          await res.arrayBuffer();
          status = res.status;
          break;
        } catch (e) {
          status = e.name === "TimeoutError" ? -1 : 0;
          retriedAfterLoss++; // same key, so a repeat is safe
        }
      }
      if (body?.key && status === 201) accepted.add(path + " " + body.key);
      raw.push({
        i,
        kind,
        status,
        ms: +(performance.now() - started).toFixed(2),
        retriedAfterLoss,
      });
    }
  };
  const began = Date.now();
  await Promise.all(Array.from({ length: 24 }, client));
  await Promise.all(injections);
  const ended = Date.now();
  let missing;
  for (let i = 0; i < 200; i++) {
    missing = (
      await sql.query(
        "SELECT count(*) FROM decision d LEFT JOIN bulletin b ON b.hearing=d.hearing AND b.version=d.version WHERE b.uid IS NULL",
      )
    ).rows[0].count;
    if (missing === "0") break;
    await sleep(100);
  }
  const caughtUp = Date.now();
  await sleep(200);
  clearInterval(sampler);
  const decisions = (
    await sql.query('SELECT hearing, version, key, "at" FROM decision')
  ).rows;
  const delays = decisions
    .map((d) => printed.get(d.hearing + ":" + d.version) - Date.parse(d.at))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const recorded = new Set(
    decisions
      .filter((d) => d.hearing.startsWith("w-"))
      .map((d) => "api/hearing/" + d.hearing + " " + d.key),
  );
  const pick = (a, q) => a[Math.ceil(a.length * q) - 1];
  const ok = (r) => r.status >= 200 && r.status < 300;
  const live = raw
    .filter((r) => r.kind === "live" && ok(r))
    .map((r) => r.ms)
    .sort((a, b) => a - b);
  const count = (f) => raw.filter(f).length;
  const restored = intervals.find((x) => x.event === "press restored");
  const summary = {
    run: name,
    requests: raw.length,
    seconds: (ended - began) / 1000,
    mix: Object.fromEntries(
      ["live", "decision", "retry", "pinned", "job"].map((k) => [
        k,
        count((r) => r.kind === k),
      ]),
    ),
    liveReadP95Ms: pick(live, 0.95),
    liveReadSamples: live.length,
    unexpectedFailures: count((r) => r.status >= 500 || r.status <= 0),
    conflicts409: count((r) => r.status === 409),
    rejected4xx: count(
      (r) => r.status >= 400 && r.status < 500 && r.status !== 409,
    ),
    timeouts: count((r) => r.status === -1),
    requestsRetriedAfterConnectionLoss: count((r) => r.retriedAfterLoss > 0),
    publicationDelayMs: {
      p50: pick(delays, 0.5),
      p95: pick(delays, 0.95),
      max: delays.at(-1),
    },
    clocks: "API, press and client run on one host and share one clock",
    largestBacklog: Math.max(...backlog.map((b) => b.pending)),
    catchUpAfterPressRestoreMs: restored
      ? backlog.find((b) => b.at > restored.at && b.pending === 0)?.at -
        restored.at
      : null,
    decisionsWithoutBulletinAfterRecovery: Number(missing),
    commandKeys: {
      acceptedByClients: accepted.size,
      inJournal: recorded.size,
      acceptedButMissing: [...accepted].filter((k) => !recorded.has(k)).length,
      journalledButUnconfirmed: [...recorded].filter((k) => !accepted.has(k))
        .length,
    },
    intervals: intervals.map((x) => ({
      ...x,
      secondsIn: (x.at - began) / 1000,
    })),
  };
  fs.writeFileSync(
    `evidence/load/${name}-raw.json`,
    JSON.stringify({ raw, backlog, caughtUp }),
  );
  press.kill();
  proxy.stop();
  await sql.end();
  await Promise.all(replicas.map((r) => r.api.stop()));
  return summary;
}
(async () => {
  fs.mkdirSync("evidence/load", { recursive: true });
  const pg = await h.startPostgres();
  try {
    const report = {
      seed: SEED,
      clients: "24 closed-loop clients, " + THINK_MS + " ms think time",
      hardware: `${os.cpus()[0].model.trim()}, ${os.cpus().length} logical CPUs, ${(os.totalmem() / 2 ** 30).toFixed(0)} GB, ${os.type()} ${os.release()}, Node ${process.version}`,
      dataset:
        "50 opened seed hearings, plus the decisions made during the run",
      topology:
        "2 API processes, embedded PostgreSQL 17, round-robin proxy in place of NGINX, database-polling press in place of Redis workers",
      healthy: await once(pg, "healthy", false),
      degraded: await once(pg, "degraded", true),
    };
    fs.writeFileSync(
      "evidence/load/report.json",
      JSON.stringify(report, null, 2),
    );
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await pg.stop();
  }
})();
