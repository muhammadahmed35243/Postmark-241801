// Exhibit C3: a candidate that passes its health check but fails a business
// rehearsal is not promoted; the previous release keeps serving.
//   npm run build && node scripts/rehearse-release.cjs
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { Client } = require("pg");
const h = require("../tests/support/harness.cjs");
const { migrate } = require("./migrate.cjs");

(async () => {
  const pg = await h.startPostgres();
  const record = { steps: [] };
  const note = (step, data) =>
    record.steps.push({ at: new Date().toISOString(), step, ...data });
  try {
    const url = await pg.create("release");
    await migrate(url);
    const env = { DATABASE_URL: url, PRESS: "inline" };
    const previous = await h.startApi({ ...env, RELEASE: "previous" });
    const proxy = await h.startProxy([previous]);
    const answered = async () => {
      const res = await fetch(proxy.base + "/health");
      return {
        release: res.headers.get("x-release"),
        requestId: res.headers.get("x-request-id"),
        status: res.status,
      };
    };
    const tokens = {};
    for (const desk of ["clerk", "inspector", "judge"])
      tokens[desk] = (await h.login(proxy.base, desk)).token;
    let version = 0;
    for (const step of require("../data/morning.json")) {
      const desk =
        step.action === "seal"
          ? "inspector"
          : step.action === "publish"
            ? "judge"
            : "clerk";
      const r = await h.call(
        proxy.base,
        "api/hearing/published",
        tokens[desk],
        {
          ...step,
          key: "m" + version,
          version,
        },
      );
      assert.equal(r.status, 201);
      version++;
    }
    const sql = new Client({ connectionString: url });
    await sql.connect();
    const checksum = async () =>
      createHash("sha256")
        .update(
          JSON.stringify(
            (
              await sql.query(
                "SELECT * FROM decision WHERE hearing='published' ORDER BY version",
              )
            ).rows,
          ),
        )
        .digest("hex");
    const baseline = (
      await h.call(proxy.base, "api/hearing/published", tokens.judge)
    ).body;
    const before = await checksum();
    note("previous release serving", {
      ...(await answered()),
      journalSha256: before,
    });

    const charter = JSON.parse(fs.readFileSync("data/quay.json", "utf8"));
    charter.rules = charter.rules.map((r) =>
      r.startsWith("R7") ? r + " & !BELL" : r,
    );
    const file = path.join(h.temp("candidate-"), "quay.json");
    fs.writeFileSync(file, JSON.stringify(charter));
    const candidate = await h.startApi({
      ...env,
      RELEASE: "candidate",
      CHARTER_FILE: file,
    });
    proxy.state.active = 0;
    const rehearsal = await h.startProxy([candidate]);
    const health = await fetch(rehearsal.base + "/health");
    note("candidate process health", {
      status: health.status,
      release: health.headers.get("x-release"),
    });
    const judged = (
      await h.call(rehearsal.base, "api/hearing/published", tokens.judge)
    ).body;
    const differs = Object.keys(baseline).filter(
      (k) => JSON.stringify(baseline[k]) !== JSON.stringify(judged[k]),
    );
    const write = await h.call(
      rehearsal.base,
      "api/hearing/published",
      tokens.clerk,
      {
        key: "probe",
        version,
        action: "deliver",
        letter: "VOID",
      },
    );
    const promote = health.ok && differs.length === 0;
    note("business rehearsal", {
      check:
        "the published hearing must read exactly as the previous release reads it",
      fieldsThatDiffer: differs,
      writeToPinnedHearing: write.status,
      promote,
    });
    assert.equal(promote, false);
    await rehearsal.stop();
    await candidate.stop();
    const after = await checksum();
    const restored = (
      await h.call(proxy.base, "api/hearing/published", tokens.judge)
    ).body;
    assert.deepEqual(restored, baseline);
    assert.equal(after, before);
    note("promotion halted; previous release confirmed", {
      ...(await answered()),
      journalSha256: after,
      publishedHearingRewritten: false,
    });
    record.whichReleaseAnswered =
      "curl -si http://HOST/health  (headers X-Release and X-Request-Id), then search the replica logs for that request id";
    fs.mkdirSync("evidence", { recursive: true });
    fs.writeFileSync(
      "evidence/release-rehearsal.json",
      JSON.stringify(record, null, 2),
    );
    console.log(JSON.stringify(record, null, 2));
    await sql.end();
    await proxy.stop();
    await previous.stop();
  } finally {
    await pg.stop();
  }
})();
