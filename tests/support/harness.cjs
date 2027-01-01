// Test harness: a real PostgreSQL server (embedded binaries), API replicas as
// separate processes, and a proxy that can switch replica or lose a reply.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const net = require("node:net");
const { spawn } = require("node:child_process");
const root = path.join(__dirname, "..", "..");
const passwords = {
  CLERK_PASSWORD: "clerk-local",
  INSPECTOR_PASSWORD: "inspector-local",
  JUDGE_PASSWORD: "judge-local",
};
const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
const temp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), name));

async function startPostgres() {
  const module_ = require("embedded-postgres");
  const EmbeddedPostgres = module_.default ?? module_;
  const port = await freePort();
  const dir = temp("pg-");
  const pg = new EmbeddedPostgres({
    databaseDir: path.join(dir, "data"),
    user: "postmark",
    password: "postmark",
    port,
    persistent: false,
    initdbFlags: ["--encoding=UTF8", "--locale=C"],
    onLog: () => {},
    onError: () => {},
  });
  await pg.initialise();
  await pg.start();
  const url = (name) =>
    `postgres://postmark:postmark@127.0.0.1:${port}/${name}`;
  return {
    url,
    create: async (name) => {
      await pg.createDatabase(name);
      return url(name);
    },
    stop: () => pg.stop(),
  };
}
const running = new Set();
async function startApi(env = {}) {
  const port = await freePort();
  const child = spawn(process.execPath, ["dist/main.js"], {
    cwd: root,
    env: {
      ...process.env,
      ...passwords,
      JWT_SECRET: "test-only-signing-key-0123456789abcdef",
      PORT: String(port),
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  running.add(child);
  child.once("exit", () => running.delete(child));
  let log = "";
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));
  const base = "http://127.0.0.1:" + port;
  for (let i = 0; ; i++) {
    try {
      if ((await fetch(base + "/health")).ok) break;
    } catch {}
    if (i > 150 || child.exitCode !== null)
      throw Error("API did not start: " + log.slice(-2000));
    await new Promise((r) => setTimeout(r, 100));
  }
  return {
    base,
    port,
    log: () => log,
    stop: () =>
      new Promise((r) => {
        if (child.exitCode !== null) return r();
        child.once("exit", r);
        child.kill();
      }),
  };
}
async function startProxy(apis) {
  const state = { active: 0, lose: false, lost: 0 };
  const server = http.createServer((req, res) => {
    const upstream = http.request(
      {
        host: "127.0.0.1",
        port: apis[state.active].port,
        method: req.method,
        path: req.url,
        headers: req.headers,
      },
      (answer) => {
        if (state.lose && req.method === "POST") {
          // the decision is committed; the clerk never hears about it
          state.lose = false;
          answer.resume();
          answer.on("end", () => {
            state.lost++;
            req.socket.destroy();
          });
          return;
        }
        res.writeHead(answer.statusCode, answer.headers);
        answer.pipe(res);
      },
    );
    upstream.on("error", () => res.destroy());
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
  });
  const port = await freePort();
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  return {
    base: "http://127.0.0.1:" + port,
    state,
    stop: () => {
      server.closeAllConnections();
      return new Promise((r) => server.close(r));
    },
  };
}
async function call(base, url, token, body, method) {
  const res = await fetch(base + "/" + url, {
    method: method ?? (body ? "POST" : "GET"),
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const login = async (base, name) =>
  (await call(base, "login", null, { name, password: name + "-local" })).body;

// a failed test must not leave replicas holding the run open
const stopAll = () => running.forEach((c) => c.kill());
module.exports = {
  stopAll,
  root,
  temp,
  freePort,
  startPostgres,
  startApi,
  startProxy,
  call,
  login,
};
