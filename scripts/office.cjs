// Command-line interface to the shared interpreter.
// usage: node scripts/office.cjs <charter.json> <command> [args]
//   validate | accept | canonical | word <bits> | graph | classify | review
//   permits | certify <bits> [LETTER] | claim-ranks <i> | claim-witness <i> <kind>
//   claim-plan | limited <n> <start> [letters...] | compare <new.json>
//   refute <claim-name|predicate.js>
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const law = require("../dist/law");
const cases = require("../dist/cases");
const [file = "data/quay.json", command = "classify", ...args] =
  process.argv.slice(2);

try {
  const source = fs.readFileSync(file, "utf8");
  const P = law.compileDoc(JSON.parse(source));
  const sha256 = createHash("sha256").update(source).digest("hex");
  const base = { charterSha256: sha256 };
  const startWord = (i) => law.mask(P, P.doc.starts[Number(i)]);
  const run = {
    validate: () => ({ accepted: true, revision: sha256 }),
    // keeps the exact original input beside the accepted canonical form
    accept: () => {
      fs.mkdirSync("revisions", { recursive: true });
      fs.writeFileSync(path.join("revisions", sha256 + ".json"), source);
      const form = JSON.stringify(law.canonical(P), null, 2);
      fs.writeFileSync(
        path.join("revisions", sha256 + ".canonical.json"),
        form,
      );
      return { accepted: true, revision: sha256, source: file };
    },
    canonical: () => law.canonical(P),
    word: () => law.explain(P, law.fromWord(P, args[0])),
    graph: () => law.dependencies(P),
    classify: () => law.catalogue(P),
    review: () => law.operational(P),
    permits: () => {
      const before = process.hrtime.bigint();
      const withLoss = law.plan(P, true);
      const noLoss = law.plan(P, false);
      return {
        revision: sha256,
        withLoss,
        noLoss: { winner: noLoss.winner },
        runtimeMs: Number(process.hrtime.bigint() - before) / 1e6,
        peakRssMb: process.resourceUsage().maxRSS / 1024,
      };
    },
    certify: () => {
      const S = law.fromWord(P, args[0]);
      const claim = { ...base, register: args[0] };
      if (!law.ground(P, S).grounded)
        return { ...claim, type: "unfounded", set: law.unfounded(P, S) };
      if (!args[1]) throw Error("Name the letter to support");
      const s = law.support(P, S, args[1]);
      return s.exists
        ? {
            ...claim,
            type: "support",
            letter: args[1],
            support: s.support,
            derivation: s.derivation,
          }
        : { ...claim, type: "no-support", letter: args[1] };
    },
    "claim-ranks": () => {
      const r = law.review(P, startWord(args[0]));
      if (!r.ranks) throw Error("This graph does not pass; use claim-witness");
      return { ...base, type: "ranks", start: r.start, ranks: r.ranks };
    },
    "claim-witness": () => {
      const w = law.review(P, startWord(args[0]))[args[1]];
      if (!w) throw Error("No witness of that kind from that start");
      return { ...base, type: "witness", kind: args[1], ...w };
    },
    "claim-plan": () => {
      const p = law.plan(P);
      return {
        ...base,
        type: "plan",
        courierLoses: true,
        winner: p.winner,
        table: p.table,
      };
    },
    // private experiment with a delivery limit; never used by the permit search
    limited: () => {
      const [n, start, ...letters] = args;
      const used = letters.slice(0, Number(n));
      const words = cases.replay(P, law.fromWord(P, start), used);
      const enabled = law.explain(P, law.fromWord(P, words.at(-1))).changes;
      const repeat = words.findIndex((w, i) => words.indexOf(w) !== i);
      return {
        limit: Number(n),
        words,
        result:
          repeat >= 0
            ? "proved infinite: a register repeats, so the cycle can recur"
            : enabled.length
              ? "still in progress at the limit"
              : "ended at a terminal",
        unlimitedRuling: law.operational(P).passes ? "passes" : "fails",
      };
    },
    compare: () =>
      cases.compareCases(
        JSON.parse(source),
        JSON.parse(fs.readFileSync(args[0], "utf8")),
      ),
    refute: () => {
      const claim = cases.CLAIMS[args[0]];
      const holds = claim
        ? claim.holds
        : require(path.resolve(args[0] || "missing-predicate"));
      return {
        claim: claim?.text ?? args[0],
        ...cases.refute((Q) => holds(Q, law)),
      };
    },
  }[command];
  if (!run) throw Error("Unknown command " + command);
  console.log(JSON.stringify(run(), null, 2));
} catch (e) {
  console.log(
    JSON.stringify(
      {
        accepted: false,
        diagnostic: e.message,
        rule: e.rule,
        position: e.position,
      },
      null,
      2,
    ),
  );
  process.exitCode = 1;
}
