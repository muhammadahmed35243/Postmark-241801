const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const law = require("../dist/law");
const { visible } = require("../dist/mail");

const load = (f) => law.compileDoc(JSON.parse(fs.readFileSync(f, "utf8")));
const quay = load("data/quay.json"),
  mirror = load("data/mirror.json"),
  twice = load("examples/twice.json"),
  clerk = load("examples/never-finishes.json");
const doc = (over = {}) => ({
  title: "t",
  letters: ["A", "B", "C"],
  rules: [],
  starts: [[]],
  required: [],
  forbidden: [],
  alarm: ["C"],
  permits: [],
  ...over,
});
const rejects = (rule, pattern) =>
  assert.throws(() => law.compileDoc(doc({ rules: [rule] })), pattern);

// parsing and diagnostics
test("rejects duplicate literal with position", () => {
  assert.throws(
    () => law.compileDoc(doc({ rules: ["R: A <- B & B"] })),
    (e) => e.rule === 1 && e.position === 13 && /duplicate/.test(e.message),
  );
});
test("rejects opposing literals", () => rejects("R: A <- B & !B", /opposing/));
test("rejects missing operand", () => rejects("R: A <- B &", /operand/));
test("rejects extra token", () => rejects("R: A <- B C", /unexpected/));
test("rejects unknown name", () => rejects("R: A <- D", /unknown/));
test("rejects detached negation", () => rejects("R: A <- ! B", /after !/));
test("rejects TRUE with another literal", () =>
  rejects("R: A <- TRUE & B", /TRUE/));
test("rejects duplicate rule identifiers", () =>
  assert.throws(
    () => law.compileDoc(doc({ rules: ["R: A <- B", "R: B <- A"] })),
    /duplicate identifier/,
  ));
test("rejects reserved letter", () =>
  assert.throws(() => law.compileDoc(doc({ letters: ["A", "TRUE", "C"] }))));
test("rejects overlapping required and forbidden", () =>
  assert.throws(() =>
    law.compileDoc(doc({ required: ["A"], forbidden: ["A"] })),
  ));
test("rejects permit with two operations", () =>
  assert.throws(() =>
    law.compileDoc(
      doc({ permits: [{ id: "P", cost: 1, add: "A", cut: "R" }] }),
    ),
  ));
test("canonical round trip preserves every requested word", () => {
  for (const P of [quay, mirror, twice]) {
    const Q = law.compileDoc(law.canonical(P));
    for (let S = 0; S < 1 << P.letters.length; S++)
      assert.equal(
        law.requested(law.toBits(Q), S),
        law.requested(law.toBits(P), S),
      );
  }
});
test("two routes to SEAL are both explained", () => {
  const seal = (w) =>
    law
      .explain(twice, law.fromWord(twice, w))
      .letters.find((l) => l.letter === "SEAL").rules;
  assert.deepEqual(
    seal("10010").map((r) => r.fires),
    [true, true],
  );
  assert.deepEqual(
    seal("10000").map((r) => r.fires),
    [true, false],
  );
});
test("self reference is a cyclic component", () => {
  const d = law.dependencies(law.compileDoc(doc({ rules: ["R: A <- A"] })));
  assert.ok(d.components.find((c) => c.letters[0] === "A").cyclic);
});

// authorship
test("quay: one grounded and one ungrounded fixed register", () => {
  const c = law.catalogue(quay);
  assert.deepEqual(
    c.fixed.map((f) => [f.word, f.grounded]),
    [
      ["10000010", true],
      ["11101101", false],
    ],
  );
  assert.equal(c.category, "Unique grounded");
});
test("mirror has no fixed register and an empty family", () => {
  const c = law.catalogue(mirror);
  assert.equal(c.category, "No fixed register");
  assert.equal(c.occurrence.ACK, "empty family");
});
test("circular pair is fixed but ungrounded for the full word", () => {
  const P = law.compileDoc(doc({ rules: ["R: A <- B", "S: B <- A"] }));
  assert.equal(law.ground(P, 0b110).grounded, false);
  assert.deepEqual(law.unfounded(P, 0b110), ["A", "B"]);
});
test("support tie is resolved by identifier order", () => {
  const P = law.compileDoc(doc({ rules: ["Z: A <- TRUE", "B: A <- TRUE"] }));
  assert.deepEqual(law.support(P, 0b100, "A").support, ["B"]);
});
test("absent letter has no support", () =>
  assert.equal(law.support(quay, 0b10000010, "INK").exists, false));

// independent checker
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "claim-"));
const check = (file, claim) => {
  const p = path.join(tmp, "claim.json");
  fs.writeFileSync(p, JSON.stringify(claim));
  try {
    return JSON.parse(
      execFileSync("node", ["scripts/checker.cjs", file, p]).toString(),
    );
  } catch (e) {
    return JSON.parse(e.stdout.toString());
  }
};
const sha = (f) =>
  createHash("sha256").update(fs.readFileSync(f)).digest("hex");
// written by hand from the quay rules, not produced by the interpreter
const positive = JSON.parse(
  fs.readFileSync("examples/claim-support.json", "utf8"),
);
test("checker accepts the hand written support", () => {
  positive.charterSha256 = sha("data/quay.json");
  assert.deepEqual(check("data/quay.json", positive), { valid: true });
});
test("checker rejects a fabricated round", () => {
  const bad = structuredClone(positive);
  bad.derivation[0].round = 2;
  assert.equal(check("data/quay.json", bad).at, "/derivation/0/round");
});
test("checker rejects a discarded rule", () => {
  const bad = { ...positive, support: ["R5", "R7"] };
  assert.equal(check("data/quay.json", bad).at, "/support/0");
});
test("checker rejects another revision", () =>
  assert.equal(check("data/mirror.json", positive).at, "/charterSha256"));
test("checker rejects a circular explanation", () => {
  const claim = {
    charterSha256: sha("data/quay.json"),
    register: "11101101",
    type: "support",
    letter: "COPY",
    support: ["R2", "R3"],
    derivation: [{ round: 1, letter: "COPY", rule: "R2" }],
  };
  assert.equal(check("data/quay.json", claim).valid, false);
});

// delivery
test("ranks: terminal zero, others one above the best successor", () => {
  const P = law.compileDoc(
    doc({ rules: ["R: A <- TRUE", "S: B <- A"], alarm: ["C"] }),
  );
  const r = law.review(P, 0);
  assert.ok(r.passes);
  assert.deepEqual(r.ranks, { "000": 2, 100: 1, 110: 0 });
});
test("mirror empty start has a shortest four edge cycle", () => {
  const r = law.review(mirror, 0);
  assert.equal(r.cycle.edges, 4);
  assert.deepEqual(r.cycle.letters, ["NOTICE", "ACK", "NOTICE", "ACK"]);
});
test("stubborn clerk: finite terminal and an infinite run", () => {
  const r = law.review(clerk, 0);
  assert.ok(r.cycle);
  assert.ok(r.terminals.some((t) => t.acceptable));
});
test("rejoin finds the least common register", () => {
  const P = law.compileDoc(doc({ rules: ["R: A <- TRUE", "S: B <- TRUE"] }));
  assert.equal(law.rejoin(P, 0b100, 0b010).word, "110");
});
test("permit winner survives every single loss (quay)", () => {
  const { winner } = law.plan(quay);
  assert.deepEqual([winner.ids, winner.cost], [["A", "D"], 5]);
  for (const lost of [null, ...winner.ids]) {
    const bits = law.effective(
      quay,
      winner.ids.filter((i) => i !== lost),
    );
    for (const s of quay.doc.starts)
      assert.ok(law.review(quay, law.mask(quay, s), bits).passes);
  }
});
test("mirror has no guarantee", () =>
  assert.equal(law.plan(mirror).winner, "No guarantee"));

// generated small charters against an independent brute force
test("200 seeded charters agree with an independent implementation", () => {
  let seed = 20270101;
  const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const L = ["A", "B", "C", "D"];
  for (let trial = 0; trial < 200; trial++) {
    const raw = Array.from({ length: 1 + rnd(5) }, () => ({
      head: L[rnd(4)],
      body: L.filter(() => rnd(3) === 0).map((l) => [l, rnd(2) === 0]),
    }));
    const P = law.compileDoc(
      doc({
        letters: L,
        alarm: ["A"],
        rules: raw.map(
          (r, i) =>
            `R${i}: ${r.head} <- ` +
            (r.body.map(([l, n]) => (n ? "!" : "") + l).join(" & ") || "TRUE"),
        ),
      }),
    );
    const expected = [];
    for (let m = 0; m < 16; m++) {
      const S = L.filter((_, i) => m & (8 >> i));
      const req = L.filter((l) =>
        raw.some(
          (r) => r.head === l && r.body.every(([x, n]) => S.includes(x) !== n),
        ),
      );
      if (req.join() !== S.join()) continue;
      const got = new Set();
      for (let k = 0; k < 5; k++)
        for (const r of raw)
          if (r.body.every(([x, n]) => (n ? !S.includes(x) : got.has(x))))
            got.add(r.head);
      expected.push([m.toString(2).padStart(4, "0"), got.size === S.length]);
    }
    assert.deepEqual(
      law.catalogue(P).fixed.map((f) => [f.word, f.grounded]),
      expected,
      `seed 20270101 trial ${trial}`,
    );
  }
});

// observed-remove set
test("concurrent add survives a remove that did not observe it", () => {
  const ops = [
    { op: "add", tag: "a", text: "Disputed", actor: "clerk" },
    { op: "remove", tag: "r", text: "Disputed", seen: ["a"] },
    { op: "add", tag: "b", text: " Disputed ", actor: "judge" },
  ];
  for (const order of [ops, [...ops].reverse()])
    assert.deepEqual(visible(order)[0].tags, ["b"]);
});
test("removal received before its addition stays effective", () =>
  assert.deepEqual(
    visible([
      { op: "remove", tag: "r", text: "x", seen: ["a"] },
      { op: "add", tag: "a", text: "x" },
    ]),
    [],
  ));
test("removal is scoped to its version and text", () =>
  assert.equal(
    visible([
      { op: "add", tag: "a", text: "x", version: 1 },
      { op: "remove", tag: "r", text: "x", version: 2, seen: ["a"] },
    ]).length,
    1,
  ));
test("three replicas converge over 90 seeded operations", () => {
  let seed = 7;
  const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const ops = [];
  for (let i = 0; i < 90; i++) {
    const text = "label" + rnd(4);
    const seen = ops
      .filter((o) => o.op === "add" && o.text === text && rnd(2))
      .map((o) => o.tag);
    ops.push(
      rnd(3)
        ? { op: "add", tag: "t" + i, text, actor: "clerk" }
        : { op: "remove", tag: "t" + i, text, seen },
    );
  }
  const deliver = () =>
    [...ops, ...ops.slice(0, 30)]
      .map((o) => [rnd(1000), o])
      .sort((a, b) => a[0] - b[0])
      .map((x) => x[1]);
  const [a, b, c] = [deliver(), deliver(), deliver()].map((d) =>
    JSON.stringify(visible(d)),
  );
  assert.equal(a, b);
  assert.equal(b, c);
  // merge is set union: commutative, associative and idempotent
  const x = ops.slice(0, 30),
    y = ops.slice(30, 60),
    z = ops.slice(60);
  const merge = (p, q) => [...new Set([...p, ...q])];
  const v = (s) => JSON.stringify(visible(s));
  assert.equal(v(merge(x, y)), v(merge(y, x)));
  assert.equal(v(merge(merge(x, y), z)), v(merge(x, merge(y, z))));
  assert.equal(v(merge(x, x)), v(x));
});
