// Pure tribunal logic built on the interpreter: replay, rulings, comparisons,
// appeal predictions and the smallest-counterexample search.
import * as law from "./law";

export type JournalStep = {
  version: number;
  action: string;
  letter?: string;
  word: string;
};

// Replay a path; stops at the first delivery that was not enabled.
export function replay(
  P: law.Program,
  start: number,
  letters: string[],
  bits = law.toBits(P),
) {
  let S = start;
  const words = [law.word(P, S)];
  letters.forEach((l, i) => {
    const diff = law.requested(bits, S) ^ S;
    if (!P.letters.includes(l) || !(diff & law.bit(P, l)))
      throw new law.Diagnostic(
        `delivery ${i + 1}: ${l} was not enabled`,
        null,
        null,
        "trace",
      );
    S ^= law.bit(P, l);
    words.push(law.word(P, S));
  });
  return words;
}

export function ruling(
  P: law.Program,
  journal: JournalStep[],
  bits = law.toBits(P),
) {
  if (!journal.length) return "No decision has been accepted.";
  const first = journal[0],
    last = journal[journal.length - 1];
  const start = parseInt(first.word, 2),
    end = parseInt(last.word, 2);
  const deliveries = journal.filter((j) => j.action === "deliver");
  const did =
    `Actually: opened at ${first.word} (v${first.version})` +
    (!deliveries.length
      ? "; no delivery"
      : deliveries.length <= 6
        ? "; " +
          deliveries
            .map((d) => `${d.letter} to ${d.word} (v${d.version})`)
            .join(", ")
        : `; ${deliveries.length} deliveries (v${deliveries[0].version} to v${deliveries.at(-1)!.version}) ending at ${deliveries.at(-1)!.word}`) +
    journal
      .filter((j) => j.action === "seal" || j.action === "publish")
      .map(
        (j) =>
          `; ${j.action === "seal" ? "sealed" : "published"} v${j.version}`,
      )
      .join("") +
    ".";
  const r = law.review(P, start, bits);
  const could: string[] = [];
  if (r.breach) could.push(`reach the alarm at ${r.breach.word}`);
  if (r.cycle) could.push(`deliver forever through ${r.cycle.word}`);
  if (r.badTerminal) could.push(`end unacceptably at ${r.badTerminal.word}`);
  const any = could.length
    ? `Some clerk could ${could.join("; could ")}.`
    : `Every clerk ends acceptably within ${r.longest!.length} deliveries.`;
  const fixed = law.requested(bits, end) === end;
  const g = law.ground(P, end);
  const truth = !fixed
    ? `${last.word} is not settled, so no authorship claim attaches to it.`
    : g.grounded
      ? `${last.word} is grounded: every present letter has an origin.`
      : `${last.word} satisfies the orders, but ${g.unexplained.join(", ")} have no origin.`;
  const none = !law.catalogue(P).groundedCount
    ? " No register is grounded; the city may claim no authored state."
    : "";
  return `${did}\nPossible: ${any}\nAuthorship: ${truth}${none}`;
}

export function compareTraces(
  P: law.Program,
  start: number,
  official: string[],
  privateRun: string[],
  bits = law.toBits(P),
) {
  const a = replay(P, start, official, bits),
    b = replay(P, start, privateRun, bits);
  let prefix = 0;
  while (
    prefix < Math.min(official.length, privateRun.length) &&
    official[prefix] === privateRun[prefix]
  )
    prefix++;
  const side = (letters: string[], words: string[], i: number) => {
    const letter = letters[i - 1];
    if (!letter) return null;
    const present = words[i][P.letters.indexOf(letter)] === "1";
    return {
      letter,
      before: words[i - 1],
      word: words[i],
      change: `${letter} ${present ? "inserted" : "withdrawn"}`,
    };
  };
  const rows = [];
  for (let i = 1; i <= Math.max(official.length, privateRun.length); i++)
    rows.push({
      index: i,
      label:
        i <= prefix
          ? "common prefix"
          : i === prefix + 1
            ? "first different instruction"
            : "later change",
      official: side(official, a, i),
      private: side(privateRun, b, i),
    });
  return { start: a[0], prefix, rows };
}

// ---------- appeal ----------
export const CONCLUSIONS = [
  "category",
  "fixed",
  "grounded",
  "operational",
  "winner",
] as const;
export function conclusions(P: law.Program) {
  const c = law.catalogue(P);
  const winner = law.plan(P).winner;
  return {
    category: c.category,
    fixed: c.fixed.map((f) => f.word).join(" ") || "none",
    grounded:
      c.fixed
        .filter((f) => f.grounded)
        .map((f) => f.word)
        .join(" ") || "none",
    operational: law.operational(P).passes ? "passes" : "fails",
    winner:
      winner === "No guarantee"
        ? winner
        : `{${winner.ids.join(",")}} cost ${winner.cost} longest ${winner.longest}`,
  };
}
export function compareCases(oldDoc: unknown, newDoc: unknown) {
  const A = law.compileDoc(oldDoc),
    B = law.compileDoc(newDoc);
  const before = conclusions(A),
    after = conclusions(B);
  let firstRegister = null;
  if (A.letters.join() === B.letters.join()) {
    const x = law.toBits(A),
      y = law.toBits(B);
    for (let S = 0; S < 1 << A.letters.length; S++) {
      const p = law.requested(x, S),
        q = law.requested(y, S);
      if (p !== q) {
        const firing = (P: law.Program) =>
          law
            .explain(P, S)
            .letters.flatMap((l) => l.rules.filter((r) => r.fires))
            .map((r) => r.source);
        firstRegister = {
          word: law.word(A, S),
          oldRequested: law.word(A, p),
          newRequested: law.word(B, q),
          oldRules: firing(A),
          newRules: firing(B),
        };
        break;
      }
    }
  }
  const t = law.plan(A).table,
    u = law.plan(B).table;
  let firstCost = null;
  for (let i = 0; i < Math.max(t.length, u.length); i++)
    if (JSON.stringify(t[i]) !== JSON.stringify(u[i])) {
      firstCost = { position: i, old: t[i] ?? null, new: u[i] ?? null };
      break;
    }
  const changed = CONCLUSIONS.filter((k) => before[k] !== after[k]);
  return { before, after, changed, firstRegister, firstCost };
}

// ---------- smallest counterexample ----------
export const CLAIMS: Record<
  string,
  { text: string; holds: (P: law.Program) => boolean }
> = {
  "fixed-is-grounded": {
    text: "Every fixed register is grounded",
    holds: (P) => law.catalogue(P).fixed.every((f) => f.grounded),
  },
  "terminal-is-grounded": {
    text: "Every terminal reached from empty mail is grounded",
    holds: (P) =>
      law
        .review(P, 0)
        .terminals.every((t) => law.ground(P, parseInt(t.word, 2)).grounded),
  },
  "grounded-means-halting": {
    text: "If a grounded register exists, every run from empty mail ends",
    holds: (P) => !law.catalogue(P).groundedCount || !law.review(P, 0).cycle,
  },
  "unique-grounded-is-reached": {
    text: "A unique grounded register is reachable from empty mail",
    holds: (P) => {
      const g = law.catalogue(P).fixed.filter((f) => f.grounded);
      return g.length !== 1 || law.review(P, 0).states.includes(g[0].word);
    },
  },
};

// Order: letters, then rules, then total body literals.
export function refute(
  holds: (P: law.Program) => boolean,
  budget = 300000,
  maxLetters = 4,
  maxRules = 4,
) {
  let tried = 0;
  const cleared: string[] = [];
  for (let n = 2; n <= maxLetters; n++) {
    const letters = "ABCD".slice(0, n).split("");
    const pool: { head: string; body: law.Literal[] }[] = [];
    for (let code = 0; code < 3 ** n; code++) {
      const body: law.Literal[] = [];
      for (let i = 0, c = code; i < n; i++, c = Math.floor(c / 3))
        if (c % 3)
          body.push({ name: letters[i], negated: c % 3 === 2, position: 0 });
      for (const head of letters) pool.push({ head, body });
    }
    pool.sort((a, b) => a.body.length - b.body.length);
    for (let k = 1; k <= maxRules; k++)
      for (let total = 0; total <= n * k; total++) {
        const chosen: number[] = [];
        const search = (from: number, left: number): law.Program | null => {
          if (chosen.length === k) {
            if (left) return null;
            if (++tried > budget) throw new Error("budget");
            const rules = chosen.map((index, i) => ({
              id: `R${i + 1}`,
              head: pool[index].head,
              body: pool[index].body,
              number: i + 1,
              source: "",
            }));
            const P: law.Program = {
              letters,
              rules,
              doc: {
                title: "counterexample",
                letters,
                rules: [],
                starts: [[]],
                required: [],
                forbidden: [],
                alarm: letters,
                permits: [],
              },
            };
            return holds(P) ? null : P;
          }
          for (let i = from; i < pool.length; i++) {
            const size = pool[i].body.length;
            if (size > left) break;
            chosen.push(i);
            const found = search(i, left - size);
            chosen.pop();
            if (found) return found;
          }
          return null;
        };
        try {
          const P = search(0, total);
          if (P)
            return {
              found: true as const,
              letters: n,
              rules: k,
              literals: total,
              tried,
              cleared,
              charter: {
                ...P.doc,
                rules: P.rules.map((r) => law.ruleText(P, r)),
              },
            };
        } catch (e) {
          if ((e as Error).message !== "budget") throw e;
          return {
            found: false as const,
            tried: budget,
            cleared,
            undecided: `stopped inside ${n} letters, ${k} rules, ${total} literals`,
          };
        }
        cleared.push(`${n} letters ${k} rules ${total} literals`);
      }
  }
  return { found: false as const, tried, cleared, undecided: null };
}
