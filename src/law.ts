// Pure interpreter: no I/O and no framework imports, shared by server, CLI and browser preview.
// A register is an integer bit mask; the first declared letter is the most significant bit,
// so numeric order equals the order of the bit words.

export type Permit = { id: string; cost: number; cut?: string; add?: string };
export type Doc = {
  title: string;
  letters: string[];
  rules: string[];
  starts: string[][];
  required: string[];
  forbidden: string[];
  alarm: string[];
  permits: Permit[];
};
export type Literal = { name: string; negated: boolean; position: number };
export type Rule = {
  id: string;
  head: string;
  body: Literal[];
  source: string;
  number: number;
};
export type Program = { doc: Doc; letters: string[]; rules: Rule[] };

export class Diagnostic extends Error {
  constructor(
    message: string,
    public rule: number | null = null,
    public position: number | null = null,
    public field = "rules",
  ) {
    super(
      rule === null
        ? `${field}: ${message}`
        : `rule ${rule}, character ${position}: ${message}`,
    );
  }
}

const LETTER = /^[A-Z]{1,12}$/;
const ID = /^[A-Z][A-Z0-9]{0,11}$/;

export function parseRule(
  source: string,
  number: number,
  letters: string[],
): Rule {
  let at = 0;
  const fail = (message: string, position = at): never => {
    throw new Diagnostic(message, number, position + 1);
  };
  const space = () => {
    while (source[at] === " " || source[at] === "\t") at++;
  };
  const word = (what: string) => {
    space();
    const m = /^[A-Za-z0-9_]+/.exec(source.slice(at));
    if (!m) fail(`expected ${what}`);
    const start = at;
    at += m![0].length;
    return { text: m![0], start };
  };
  const symbol = (s: string) => {
    space();
    if (!source.startsWith(s, at)) fail(`expected "${s}"`);
    at += s.length;
  };
  const id = word("rule identifier");
  if (!ID.test(id.text)) fail("invalid rule identifier", id.start);
  symbol(":");
  const head = word("head letter");
  if (!letters.includes(head.text))
    fail(`unknown letter ${head.text}`, head.start);
  symbol("<-");
  const body: Literal[] = [];
  let unconditional = false;
  for (;;) {
    space();
    const position = at;
    const negated = source[at] === "!";
    if (negated) at++;
    // "!" must be immediately followed by its letter.
    if (negated && (source[at] === " " || source[at] === "\t"))
      fail("expected letter immediately after !");
    const name = word("operand").text;
    if (name === "TRUE") {
      if (negated || body.length) fail("TRUE must stand alone", position);
      unconditional = true;
    } else {
      if (!letters.includes(name)) fail(`unknown letter ${name}`, position);
      const prior = body.find((l) => l.name === name);
      if (prior)
        fail(
          prior.negated === negated
            ? `duplicate literal ${name}`
            : `opposing literals on ${name}`,
          position,
        );
      body.push({ name, negated, position: position + 1 });
      if (body.length > 4) fail("more than four literals", position);
    }
    space();
    if (at === source.length) break;
    if (source[at] !== "&") fail("unexpected token");
    if (unconditional) fail("TRUE must stand alone");
    at++;
  }
  return { id: id.text, head: head.text, body, source, number };
}

export function compileDoc(input: unknown): Program {
  const bad = (field: string, message: string): never => {
    throw new Diagnostic(message, null, null, field);
  };
  const doc = input as Doc;
  if (!doc || typeof doc !== "object" || Array.isArray(doc))
    bad("document", "expected an object");
  const fields = [
    "title",
    "letters",
    "rules",
    "starts",
    "required",
    "forbidden",
    "alarm",
    "permits",
  ];
  for (const k of Object.keys(doc))
    if (!fields.includes(k)) bad(k, "unknown field");
  if (typeof doc.title !== "string" || !doc.title.trim())
    bad("title", "expected a non-empty string");
  for (const k of fields.slice(1))
    if (!Array.isArray((doc as any)[k])) bad(k, "expected a list");
  const L = doc.letters;
  if (L.length < 2 || L.length > 12)
    bad("letters", "use two to twelve letters");
  if (new Set(L).size !== L.length) bad("letters", "names must be distinct");
  for (const l of L)
    if (typeof l !== "string" || !LETTER.test(l) || l === "TRUE")
      bad("letters", `invalid letter name ${l}`);
  const set = (field: string, list: unknown) => {
    if (!Array.isArray(list)) bad(field, "expected a list");
    const a = list as string[];
    if (new Set(a).size !== a.length) bad(field, "members must be distinct");
    for (const x of a) if (!L.includes(x)) bad(field, `undeclared letter ${x}`);
  };
  set("required", doc.required);
  set("forbidden", doc.forbidden);
  set("alarm", doc.alarm);
  if (!doc.alarm.length) bad("alarm", "must be non-empty");
  if (doc.required.some((x) => doc.forbidden.includes(x)))
    bad("forbidden", "required and forbidden must be disjoint");
  if (doc.starts.length < 1 || doc.starts.length > 4)
    bad("starts", "use one to four starting registers");
  doc.starts.forEach((s, i) => set(`starts/${i}`, s));
  if (
    new Set(doc.starts.map((s) => [...s].sort().join())).size !==
    doc.starts.length
  )
    bad("starts", "starting registers must be distinct");
  if (doc.rules.length > 24) bad("rules", "at most 24 rules");
  const rules = doc.rules.map((r, i) => {
    if (typeof r !== "string") bad(`rules/${i}`, "expected a string");
    return parseRule(r, i + 1, L);
  });
  rules.forEach((r, i) => {
    if (rules.findIndex((q) => q.id === r.id) !== i)
      throw new Diagnostic(`duplicate identifier ${r.id}`, i + 1, 1);
  });
  if (doc.permits.length > 8) bad("permits", "at most eight permits");
  const ids = new Set<string>();
  doc.permits.forEach((p, i) => {
    const f = `permits/${i}`;
    if (!p || typeof p !== "object") bad(f, "expected an object");
    if (Object.keys(p).some((k) => !["id", "cost", "cut", "add"].includes(k)))
      bad(f, "unknown field");
    if (typeof p.id !== "string" || !ID.test(p.id) || ids.has(p.id))
      bad(f, "identifier must be unique and rule-style");
    ids.add(p.id);
    if (!Number.isInteger(p.cost) || p.cost < 1 || p.cost > 9)
      bad(f, "cost must be an integer from 1 to 9");
    if ((p.cut === undefined) === (p.add === undefined))
      bad(f, "exactly one of cut or add");
    if (p.cut !== undefined && !rules.some((r) => r.id === p.cut))
      bad(f, `unknown rule ${p.cut}`);
    if (p.add !== undefined && !L.includes(p.add))
      bad(f, `undeclared letter ${p.add}`);
  });
  return { doc, letters: L, rules };
}

// ---------- words ----------
export const bit = (P: Program, l: string) =>
  1 << (P.letters.length - 1 - P.letters.indexOf(l));
export const mask = (P: Program, names: string[]) =>
  names.reduce((m, l) => m | bit(P, l), 0);
export const word = (P: Program, m: number) =>
  m.toString(2).padStart(P.letters.length, "0");
export const names = (P: Program, m: number) =>
  P.letters.filter((l) => m & bit(P, l));
export const fromWord = (P: Program, w: string) => {
  if (w.length !== P.letters.length || /[^01]/.test(w))
    throw new Diagnostic("enter one bit per letter", null, null, "word");
  return parseInt(w, 2);
};
const ascii = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
export const compareLists = (a: string[], b: string[]) => {
  for (let i = 0; i < Math.min(a.length, b.length); i++)
    if (a[i] !== b[i]) return ascii(a[i], b[i]);
  return a.length - b.length;
};
const size = (m: number) => {
  let n = 0;
  for (; m; m &= m - 1) n++;
  return n;
};

// ---------- canonical form ----------
export function ruleText(P: Program, r: Rule) {
  const body = [...r.body]
    .sort((a, b) => P.letters.indexOf(a.name) - P.letters.indexOf(b.name))
    .map((l) => (l.negated ? "!" : "") + l.name);
  return `${r.id}: ${r.head} <- ${body.join(" & ") || "TRUE"}`;
}
export function canonical(P: Program): Doc {
  const order = (a: string[]) => P.letters.filter((l) => a.includes(l));
  return {
    title: P.doc.title,
    letters: [...P.letters],
    rules: [...P.rules]
      .sort((a, b) => ascii(a.id, b.id))
      .map((r) => ruleText(P, r)),
    starts: P.doc.starts.map(order),
    required: order(P.doc.required),
    forbidden: order(P.doc.forbidden),
    alarm: order(P.doc.alarm),
    permits: [...P.doc.permits].sort((a, b) => ascii(a.id, b.id)),
  };
}

// ---------- evaluation ----------
type Bits = { id: string; head: number; pos: number; neg: number };
export const toBits = (P: Program, rules: Rule[] = P.rules): Bits[] =>
  rules.map((r) => ({
    id: r.id,
    head: bit(P, r.head),
    pos: mask(
      P,
      r.body.filter((l) => !l.negated).map((l) => l.name),
    ),
    neg: mask(
      P,
      r.body.filter((l) => l.negated).map((l) => l.name),
    ),
  }));
const fires = (r: Bits, S: number) => (r.pos & S) === r.pos && !(r.neg & S);
export const requested = (rules: Bits[], S: number) =>
  rules.reduce((m, r) => (fires(r, S) ? m | r.head : m), 0);

export function explain(P: Program, S: number) {
  const bits = toBits(P);
  const req = requested(bits, S);
  return {
    word: word(P, S),
    requested: word(P, req),
    changes: names(P, req ^ S).sort(),
    letters: P.letters.map((l) => ({
      letter: l,
      present: !!(S & bit(P, l)),
      requested: !!(req & bit(P, l)),
      rules: P.rules
        .filter((r) => r.head === l)
        .map((r) => {
          const blockers = r.body.filter(
            (x) => !!(S & bit(P, x.name)) === x.negated,
          );
          return {
            id: r.id,
            source: r.source,
            fires: !blockers.length,
            blockers: blockers.map((x) => (x.negated ? "!" : "") + x.name),
          };
        }),
    })),
  };
}

export function dependencies(P: Program) {
  const edges = P.rules.flatMap((r) =>
    r.body.map((l) => ({
      from: l.name,
      to: r.head,
      sign: l.negated ? "negative" : "positive",
      rule: r.id,
      ruleNumber: r.number,
      position: l.position,
      source: r.source,
    })),
  );
  const reach = (a: string) => {
    const seen = new Set<string>([a]),
      queue = [a];
    for (const x of queue)
      for (const e of edges)
        if (e.from === x && !seen.has(e.to)) {
          seen.add(e.to);
          queue.push(e.to);
        }
    return seen;
  };
  const closure = new Map(P.letters.map((l) => [l, reach(l)]));
  const components: { letters: string[]; cyclic: boolean }[] = [];
  const done = new Set<string>();
  for (const a of P.letters) {
    if (done.has(a)) continue;
    const letters = P.letters.filter(
      (b) => closure.get(a)!.has(b) && closure.get(b)!.has(a),
    );
    letters.forEach((l) => done.add(l));
    components.push({
      letters,
      cyclic:
        letters.length > 1 || edges.some((e) => e.from === a && e.to === a),
    });
  }
  return { edges, components };
}

// ---------- authorship ----------
export function ground(P: Program, S: number) {
  // Negative tests are settled against S once and stay fixed.
  const surviving = toBits(P).filter((r) => !(r.neg & S));
  let derived = 0;
  const rounds: { round: number; letter: string; rules: string[] }[] = [];
  for (let round = 1; ; round++) {
    const ready = surviving.filter(
      (r) => !(derived & r.head) && (r.pos & derived) === r.pos,
    );
    if (!ready.length) break;
    const add = ready.reduce((m, r) => m | r.head, 0);
    for (const letter of names(P, add))
      rounds.push({
        round,
        letter,
        rules: ready
          .filter((r) => r.head === bit(P, letter))
          .map((r) => r.id)
          .sort(),
      });
    derived |= add;
  }
  return {
    grounded: derived === S,
    derived,
    rounds,
    surviving: surviving.map((r) => r.id),
    unexplained: names(P, S & ~derived),
  };
}

export function catalogue(P: Program) {
  const bits = toBits(P);
  const { edges } = dependencies(P);
  const fixed = [];
  for (let S = 0; S < 1 << P.letters.length; S++)
    if (requested(bits, S) === S) {
      const g = ground(P, S);
      fixed.push({
        word: word(P, S),
        present: names(P, S),
        ...g,
        // edges among present letters that have no origin
        unexplainedEdges: edges
          .filter(
            (e) =>
              g.unexplained.includes(e.from) && g.unexplained.includes(e.to),
          )
          .map(({ from, to, sign, rule }) => ({ from, to, sign, rule })),
      });
    }
  const grounded = fixed.filter((f) => f.grounded);
  const category = !fixed.length
    ? "No fixed register"
    : !grounded.length
      ? "Fixed but ungrounded"
      : grounded.length === 1
        ? "Unique grounded"
        : "Multiple grounded";
  const occurrence: Record<string, string> = {};
  // a grounded register that refutes "every grounded register contains l"
  const counterexample: Record<string, string> = {};
  for (const l of P.letters) {
    const n = grounded.filter((g) => g.present.includes(l)).length;
    occurrence[l] = !grounded.length
      ? "empty family"
      : n === grounded.length
        ? "every"
        : n
          ? "some"
          : "none";
    const without = grounded.find((g) => !g.present.includes(l));
    if (without) counterexample[l] = without.word;
  }
  return {
    category,
    fixedCount: fixed.length,
    groundedCount: grounded.length,
    fixed,
    occurrence,
    counterexample,
  };
}

// Minimum support: shortest path over derived-letter sets. Every rule of a minimum support
// adds a new letter. For equal-size id sets, adding the same id preserves their order,
// so keeping only the least list per derived set is exact.
export function support(P: Program, S: number, letter: string) {
  const g = ground(P, S);
  if (!g.grounded)
    throw new Diagnostic("register is not grounded", null, null, "word");
  const target = bit(P, letter);
  if (!(g.derived & target))
    return { letter, exists: false as const, statement: "no support exists" };
  const surviving = toBits(P).filter((r) => g.surviving.includes(r.id));
  let layer = new Map<number, string[]>([[0, []]]);
  for (let k = 1; k <= P.letters.length; k++) {
    const next = new Map<number, string[]>();
    for (const [derived, ids] of layer)
      for (const r of surviving) {
        if (derived & r.head || (r.pos & derived) !== r.pos) continue;
        const list = [...ids, r.id].sort();
        const old = next.get(derived | r.head);
        if (!old || compareLists(list, old) < 0)
          next.set(derived | r.head, list);
      }
    const hits = [...next].filter(([d]) => d & target).map(([, ids]) => ids);
    if (hits.length) {
      const chosen = hits.sort(compareLists)[0];
      return {
        letter,
        exists: true as const,
        support: chosen,
        size: k,
        derivation: derive(P, surviving, chosen),
      };
    }
    layer = next;
  }
  throw new Error("unreachable");
}
function derive(P: Program, rules: Bits[], ids: string[]) {
  const used = rules.filter((r) => ids.includes(r.id));
  const out: { round: number; letter: string; rule: string }[] = [];
  let derived = 0;
  for (let round = 1; ; round++) {
    const ready = used.filter(
      (r) => !(derived & r.head) && (r.pos & derived) === r.pos,
    );
    if (!ready.length) return out;
    for (const r of ready)
      out.push({ round, letter: names(P, r.head)[0], rule: r.id });
    derived |= ready.reduce((m, r) => m | r.head, 0);
  }
}

export function unfounded(P: Program, S: number) {
  const bits = toBits(P);
  if (requested(bits, S) !== S || ground(P, S).grounded)
    throw new Diagnostic(
      "register is not fixed and ungrounded",
      null,
      null,
      "word",
    );
  const active = bits.filter((r) => fires(r, S));
  let best: string[] | null = null;
  for (let U = S; U; U = (U - 1) & S) {
    if (best && size(U) > best.length) continue;
    if (!active.every((r) => !(r.head & U) || r.pos & U)) continue;
    const list = names(P, U).sort();
    if (!best || list.length < best.length || compareLists(list, best) < 0)
      best = list;
  }
  return best!;
}

// ---------- delivery ----------
export type Step = { from: string; to: string; letter: string };
export function graph(P: Program, start: number, bits: Bits[] = toBits(P)) {
  const order = [...P.letters].sort().map((l) => [l, bit(P, l)] as const);
  const states = [start];
  const next = new Map<number, [string, number][]>();
  // Breadth first with letters in ASCII order: the first path found to a word is
  // the shortest and, among shortest, the least letter sequence.
  const path = new Map<number, string[]>([[start, []]]);
  for (const S of states) {
    const diff = requested(bits, S) ^ S;
    const out: [string, number][] = [];
    for (const [l, b] of order)
      if (diff & b) {
        const T = S ^ b;
        out.push([l, T]);
        if (!path.has(T)) {
          path.set(T, [...path.get(S)!, l]);
          states.push(T);
        }
      }
    next.set(S, out);
  }
  return { states, next, path };
}

export type Witness = {
  start: string;
  letters: string[];
  word: string;
  edges: number;
  cycleEntry?: number;
};
const compareWitness = (a: Witness, b: Witness) =>
  a.edges - b.edges ||
  ascii(a.start, b.start) ||
  compareLists(a.letters, b.letters) ||
  (a.cycleEntry ?? 0) - (b.cycleEntry ?? 0);

export function review(P: Program, start: number, bits: Bits[] = toBits(P)) {
  const g = graph(P, start, bits);
  const alarm = mask(P, P.doc.alarm),
    required = mask(P, P.doc.required),
    forbidden = mask(P, P.doc.forbidden);
  const program = { ...P, rules: P.rules };
  const groundedIn = (S: number) => {
    let derived = 0;
    const alive = bits.filter((r) => !(r.neg & S));
    for (let changed = true; changed;) {
      changed = false;
      for (const r of alive)
        if (!(derived & r.head) && (r.pos & derived) === r.pos) {
          derived |= r.head;
          changed = true;
        }
    }
    return derived === S;
  };
  const W = (S: number) => word(program, S);
  const here = (S: number): Witness => ({
    start: W(start),
    letters: g.path.get(S)!,
    word: W(S),
    edges: g.path.get(S)!.length,
  });
  const terminals = g.states.filter((S) => !g.next.get(S)!.length);
  const acceptable = (S: number) =>
    groundedIn(S) && (S & required) === required && !(S & forbidden);
  const best = (a: Witness[]) => a.sort(compareWitness)[0] ?? null;
  const breach = best(g.states.filter((S) => (S & alarm) === alarm).map(here));
  const badTerminal = best(terminals.filter((S) => !acceptable(S)).map(here));
  const loops: Witness[] = [];
  let shortest = Infinity;
  for (const v of g.states) {
    // a cycle has at least two deliveries, since each one changes a bit
    if (g.path.get(v)!.length + 2 > shortest) break;
    // shortest, least cycle through v
    const seen = new Map<number, string[]>([[v, []]]);
    const queue = [v];
    search: for (const S of queue)
      for (const [l, T] of g.next.get(S)!) {
        const letters = [...seen.get(S)!, l];
        if (T === v) {
          const prefix = g.path.get(v)!;
          loops.push({
            start: W(start),
            letters: [...prefix, ...letters],
            word: W(v),
            edges: prefix.length + letters.length,
            cycleEntry: prefix.length,
          });
          shortest = Math.min(shortest, prefix.length + letters.length);
          break search;
        }
        if (!seen.has(T)) {
          seen.set(T, letters);
          queue.push(T);
        }
      }
  }
  const cycle = best(loops);
  const passes = !breach && !badTerminal && !cycle;
  let ranks: Record<string, number> | null = null;
  let longest: { length: number; letters: string[] } | null = null;
  if (!cycle) {
    const memo = new Map<number, number>();
    const rank = (S: number): number => {
      let r = memo.get(S);
      if (r === undefined) {
        r = g.next.get(S)!.reduce((m, [, T]) => Math.max(m, 1 + rank(T)), 0);
        memo.set(S, r);
      }
      return r;
    };
    const letters: string[] = [];
    for (let S = start; rank(S) > 0;) {
      const [l, T] = g.next.get(S)!.find(([, T]) => rank(T) === rank(S) - 1)!;
      letters.push(l);
      S = T;
    }
    if (passes)
      ranks = Object.fromEntries(
        [...g.states].sort((a, b) => a - b).map((S) => [W(S), rank(S)]),
      );
    longest = { length: rank(start), letters };
  }
  const closureVerified =
    !!ranks &&
    g.states.every((S) => {
      const out = g.next.get(S)!;
      return (
        out.every(([, T]) => W(T) in ranks!) &&
        ranks![W(S)] ===
          out.reduce((m, [, T]) => Math.max(m, 1 + ranks![W(T)]), 0)
      );
    });
  return {
    start: W(start),
    passes,
    closureVerified,
    states: g.states.map(W),
    edges: g.states.flatMap((S) =>
      g.next
        .get(S)!
        .map(([letter, T]): Step => ({ from: W(S), to: W(T), letter })),
    ),
    terminals: terminals.map((S) => ({
      word: W(S),
      acceptable: acceptable(S),
    })),
    breach,
    badTerminal,
    cycle,
    ranks,
    longest,
  };
}
export function operational(
  P: Program,
  bits = toBits(P),
  starts = P.doc.starts.map((s) => mask(P, s)),
) {
  const runs = starts.map((s) => review(P, s, bits));
  const pick = (k: "breach" | "badTerminal" | "cycle") =>
    runs
      .map((r) => r[k])
      .filter((w): w is Witness => !!w)
      .sort(compareWitness)[0] ?? null;
  return {
    passes: runs.every((r) => r.passes),
    // shortest over all starts: edges, then start word, then letters, then cycle entry
    shortest: {
      breach: pick("breach"),
      badTerminal: pick("badTerminal"),
      cycle: pick("cycle"),
    },
    runs,
  };
}

// Earliest register reachable from both successors: least total path length, then word.
export function rejoin(P: Program, a: number, b: number) {
  const x = graph(P, a),
    y = graph(P, b);
  const found = x.states
    .filter((S) => y.path.has(S))
    .map((S) => ({
      word: word(P, S),
      total: x.path.get(S)!.length + y.path.get(S)!.length,
      left: x.path.get(S)!,
      right: y.path.get(S)!,
    }))
    .sort((p, q) => p.total - q.total || ascii(p.word, q.word));
  return found[0] ?? null;
}

// ---------- permits ----------
export function effective(P: Program, ids: string[]): Bits[] {
  const chosen = ids.map((id) => {
    const p = P.doc.permits.find((q) => q.id === id);
    if (!p) throw new Diagnostic(`unknown permit ${id}`, null, null, "permits");
    return p;
  });
  return [
    ...toBits(P).filter((r) => !chosen.some((p) => p.cut === r.id)),
    ...chosen
      .filter((p) => p.add !== undefined)
      .map((p) => ({
        id: "+" + p.id,
        head: bit(P, p.add!),
        pos: 0,
        neg: 0,
      })),
  ];
}

export type PlanOptions = {
  courierLoses?: boolean;
  immune?: string[]; // permits the courier can never lose
  excluded?: string[]; // starting words left out of an appeal
};
export type Failure = {
  lost: string | null;
  start: string;
  kind: "breach" | "badTerminal" | "cycle";
  letters: string[];
  cycleEntry?: number;
};
export type Row = {
  ids: string[];
  cost: number;
  qualifies: boolean;
  longest: number | null;
  failure: Failure | null;
};
export function planner(P: Program, options: PlanOptions = {}) {
  const { courierLoses = true, immune = [], excluded = [] } = options;
  const permits = [...P.doc.permits].sort((a, b) => ascii(a.id, b.id));
  const cache = new Map<
    string,
    { failure: Omit<Failure, "lost"> | null; longest: number }
  >();
  const starts = P.doc.starts
    .map((s) => mask(P, s))
    .filter((s) => !excluded.includes(word(P, s)))
    .sort((a, b) => a - b);
  const test = (ids: string[]) => {
    const bits = effective(P, ids);
    const signature = [
      ...new Set(bits.map((r) => `${r.head}.${r.pos}.${r.neg}`)),
    ]
      .sort()
      .join();
    let result = cache.get(signature);
    if (!result) {
      result = { failure: null, longest: 0 };
      for (const s of starts) {
        const r = review(P, s, bits);
        if (!r.passes) {
          const kind = r.breach
            ? "breach"
            : r.badTerminal
              ? "badTerminal"
              : "cycle";
          const w = r[kind]!;
          result.failure = {
            start: w.start,
            kind,
            letters: w.letters,
            cycleEntry: w.cycleEntry,
          };
          break;
        }
        result.longest = Math.max(result.longest, r.longest!.length);
      }
      cache.set(signature, result);
    }
    return result;
  };
  const evaluate = (m: number): Row => {
    const chosen = permits.filter((_, i) => m & (1 << i));
    const ids = chosen.map((p) => p.id);
    const losses: (string | null)[] = [
      null,
      ...(courierLoses ? ids.filter((id) => !immune.includes(id)) : []),
    ];
    let longest = 0;
    let failure: Failure | null = null;
    for (const lost of losses) {
      const r = test(ids.filter((id) => id !== lost));
      if (r.failure) {
        failure = { lost, ...r.failure };
        break;
      }
      longest = Math.max(longest, r.longest);
    }
    return {
      ids,
      cost: chosen.reduce((a, p) => a + p.cost, 0),
      qualifies: !failure,
      longest: failure ? null : longest,
      failure,
    };
  };
  return {
    total: 1 << permits.length,
    evaluate,
    distinct: () => cache.size,
  };
}
export const compareRows = (a: Row, b: Row) =>
  a.cost - b.cost ||
  (a.longest ?? 1e9) - (b.longest ?? 1e9) ||
  a.ids.length - b.ids.length ||
  compareLists(a.ids, b.ids);

export function plan(P: Program, options: PlanOptions | boolean = {}) {
  const o = typeof options === "boolean" ? { courierLoses: options } : options;
  const search = planner(P, o);
  const table: Row[] = [];
  for (let m = 0; m < search.total; m++) table.push(search.evaluate(m));
  table.sort(compareRows);
  return {
    options: o,
    winner: table.find((t) => t.qualifies) ?? ("No guarantee" as const),
    distinctRuleSets: search.distinct(),
    setsConsidered: table.length,
    table,
  };
}
