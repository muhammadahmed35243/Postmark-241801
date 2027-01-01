const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs");
const law = require("../dist/law");
const cases = require("../dist/cases");
const load = () => import("../web/stream.js");
const quay = law.compileDoc(
  JSON.parse(fs.readFileSync("data/quay.json", "utf8")),
);
const mirror = law.compileDoc(
  JSON.parse(fs.readFileSync("data/mirror.json", "utf8")),
);

test("duplicate and missing events never corrupt the timeline", async () => {
  const { applyEvent } = await load();
  const one = applyEvent([], { version: 1 });
  assert.equal(one.status, "applied");
  assert.equal(applyEvent(one.timeline, { version: 1 }).status, "duplicate");
  const gap = applyEvent(one.timeline, { version: 3 });
  assert.equal(gap.status, "gap");
  assert.equal(gap.timeline.length, 1);
});
test("an older snapshot reply arriving last is ignored", async () => {
  const { applySnapshot } = await load();
  const now = [{ version: 1 }, { version: 2 }];
  assert.equal(applySnapshot(now, [{ version: 1 }]), now);
});
test("a superseded analysis cannot replace a newer one", async () => {
  const { latest } = await load();
  const ticket = latest();
  const older = ticket(),
    newer = ticket();
  assert.equal(older(), false);
  assert.equal(newer(), true);
});
const words = (s) => s.split(/\s+/).filter(Boolean).length;
const journal = (P, start, letters) => {
  const seq = cases.replay(P, law.fromWord(P, start), letters);
  return [
    { version: 1, action: "open", word: seq[0] },
    ...letters.map((letter, i) => ({
      version: i + 2,
      action: "deliver",
      letter,
      word: seq[i + 1],
    })),
  ];
};
test("rulings stay within 150 words and cite words and versions", () => {
  for (const [P, start, letters] of [
    [quay, "00000000", ["BELL", "VOID"]],
    [mirror, "0000100", ["ACK", "NOTICE", "ACK", "NOTICE"]],
  ]) {
    const text = cases.ruling(P, journal(P, start, letters));
    assert.ok(words(text) <= 150, text);
    assert.ok(text.includes(start) && text.includes("(v2)"));
  }
});
test("split docket labels prefix, divergence and later changes", () => {
  const t = cases.compareTraces(quay, 0, ["BELL", "VOID"], ["VOID", "BELL"]);
  assert.equal(t.prefix, 0);
  assert.deepEqual(
    t.rows.map((r) => r.label),
    ["first different instruction", "later change"],
  );
});
test("appeal comparison locates the first cost difference", () => {
  const changed = structuredClone(quay.doc);
  changed.permits[0].cost = 9;
  const r = cases.compareCases(quay.doc, changed);
  assert.ok(r.changed.includes("winner"));
  assert.equal(r.firstRegister, null);
  assert.ok(r.firstCost);
});
test("smallest counterexample: one self supporting rule", () => {
  const r = cases.refute(cases.CLAIMS["fixed-is-grounded"].holds);
  assert.deepEqual([r.letters, r.rules, r.literals], [2, 1, 1]);
  assert.deepEqual(r.charter.rules, ["R1: A <- A"]);
});
test("an immune permit changes what must survive loss", () => {
  const plain = law.plan(quay).winner;
  const immune = law.plan(quay, { immune: ["D"] }).winner;
  assert.deepEqual(plain.ids, ["A", "D"]);
  assert.deepEqual(immune.ids, ["D"]);
});
test("checker verifies the permit bounds and rejects a forged winner", () => {
  const { execFileSync } = require("node:child_process");
  const claim = JSON.parse(
    execFileSync("node", [
      "scripts/office.cjs",
      "data/quay.json",
      "claim-plan",
    ]).toString(),
  );
  const file = require("node:path").join(
    require("node:os").tmpdir(),
    "plan-" + process.pid + ".json",
  );
  const check = () => {
    fs.writeFileSync(file, JSON.stringify(claim));
    const out = require("node:child_process").spawnSync("node", [
      "scripts/checker.cjs",
      "data/quay.json",
      file,
    ]);
    return JSON.parse(out.stdout.toString());
  };
  assert.deepEqual(check(), { valid: true });
  claim.winner = claim.table.filter((r) => r.qualifies)[1];
  assert.equal(check().valid, false);
});
test("permits and revision are pinned at opening; the seal names the cycle", () => {
  const { opening, decide, faithful } = require("../dist/hearing");
  let s = decide(
    opening(),
    { key: "a", version: 0, action: "open", permits: ["D", "A"] },
    "clerk",
  );
  assert.deepEqual(s.permits, ["A", "D"]);
  assert.match(s.revision, /^[0-9a-f]{64}$/);
  s = decide(
    s,
    { key: "b", version: 1, action: "deliver", letter: "BELL" },
    "clerk",
  );
  assert.ok(faithful(s));
  assert.equal(faithful({ ...s, trace: ["00000000", "01000000"] }), false);
  assert.throws(
    () => decide(s, { key: "c", version: 2, action: "seal" }, "inspector"),
    /still active/,
  );
});
