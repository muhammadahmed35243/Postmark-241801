// Independent certificate checker. Deliberately imports nothing from the application:
// only node:fs and node:crypto. It has its own parser and its own closure.
// usage: node scripts/checker.cjs <charter.json> <claim.json>
const fs = require("node:fs");
const { createHash } = require("node:crypto");

class Reject extends Error {
  constructor(at, reason) {
    super(reason);
    this.at = at;
  }
}
const need = (ok, at, reason) => {
  if (!ok) throw new Reject(at, reason);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function read(doc) {
  return doc.rules.map((line) => {
    const m = /^\s*(\w+)\s*:\s*(\w+)\s*<-(.*)$/.exec(line);
    need(m, "/charter", "unreadable rule: " + line);
    const terms = m[3]
      .split("&")
      .map((t) => t.trim())
      .filter((t) => t !== "TRUE");
    return {
      id: m[1],
      head: m[2],
      yes: terms.filter((t) => t[0] !== "!"),
      no: terms.filter((t) => t[0] === "!").map((t) => t.slice(1)),
    };
  });
}
function closure(rules) {
  const got = new Set();
  let grew = true;
  while (grew) {
    grew = false;
    for (const r of rules)
      if (!got.has(r.head) && r.yes.every((x) => got.has(x))) {
        got.add(r.head);
        grew = true;
      }
  }
  return got;
}
function* choose(list, k, from = 0) {
  if (k === 0) return yield [];
  for (let i = from; i <= list.length - k; i++)
    for (const rest of choose(list, k - 1, i + 1)) yield [list[i], ...rest];
}
const order = (a, b) => {
  for (let i = 0; i < a.length; i++)
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
};

// ---- delivery order claims ----
const wordOf = (doc, S) => doc.letters.map((l) => (S.has(l) ? 1 : 0)).join("");
const setOf = (doc, w) => new Set(doc.letters.filter((_, i) => w[i] === "1"));
const requestedIn = (rules, S) =>
  new Set(
    rules
      .filter(
        (r) => r.yes.every((x) => S.has(x)) && !r.no.some((x) => S.has(x)),
      )
      .map((r) => r.head),
  );
const moves = (doc, rules, S) => {
  const req = requestedIn(rules, S);
  return doc.letters.filter((l) => req.has(l) !== S.has(l)).sort();
};
const apply = (S, l) => {
  const T = new Set(S);
  T.delete(l) || T.add(l);
  return T;
};
const isGrounded = (rules, S) => {
  const got = closure(rules.filter((r) => !r.no.some((x) => S.has(x))));
  return got.size === S.size && [...S].every((x) => got.has(x));
};
const acceptable = (doc, rules, S) =>
  isGrounded(rules, S) &&
  doc.required.every((x) => S.has(x)) &&
  !doc.forbidden.some((x) => S.has(x));
const starting = (doc) => doc.starts.map((s) => wordOf(doc, new Set(s))).sort();

// longest run from S, or throws if a run breaches, cycles or ends badly
function height(doc, rules, S, memo, open) {
  const w = wordOf(doc, S);
  if (memo.has(w)) return memo.get(w);
  if (open.has(w) || doc.alarm.every((x) => S.has(x))) throw new Error(w);
  open.add(w);
  const next = moves(doc, rules, S);
  if (!next.length && !acceptable(doc, rules, S)) throw new Error(w);
  let h = 0;
  for (const l of next)
    h = Math.max(h, 1 + height(doc, rules, apply(S, l), memo, open));
  open.delete(w);
  memo.set(w, h);
  return h;
}
function walk(doc, rules, w, at) {
  need(starting(doc).includes(w.start), at + "/start", "not a listed start");
  let S = setOf(doc, w.start);
  const words = [w.start];
  let breached = doc.alarm.every((x) => S.has(x));
  w.letters.forEach((l, i) => {
    need(
      moves(doc, rules, S).includes(l),
      `${at}/letters/${i}`,
      "that delivery is not enabled",
    );
    S = apply(S, l);
    words.push(wordOf(doc, S));
    breached = breached || doc.alarm.every((x) => S.has(x));
  });
  if (w.kind === "breach")
    need(
      doc.alarm.every((x) => S.has(x)),
      at,
      "path does not end in a breach",
    );
  else if (w.kind === "badTerminal")
    need(
      !moves(doc, rules, S).length && !acceptable(doc, rules, S),
      at,
      "path does not end at an unacceptable terminal",
    );
  else if (w.kind === "cycle")
    need(
      Number.isInteger(w.cycleEntry) &&
        w.cycleEntry < w.letters.length &&
        words[w.cycleEntry] === wordOf(doc, S),
      at + "/cycleEntry",
      "path does not close a nonempty cycle",
    );
  else need(false, at + "/kind", "unknown witness kind");
}
function changed(rules, permits, ids) {
  const chosen = permits.filter((p) => ids.includes(p.id));
  return [
    ...rules.filter((r) => !chosen.some((p) => p.cut === r.id)),
    ...chosen
      .filter((p) => p.add)
      .map((p) => ({ id: "+" + p.id, head: p.add, yes: [], no: [] })),
  ];
}
function checkPlan(doc, rules, claim) {
  const permits = doc.permits;
  const all = new Map(
    claim.table.map((row, i) => [JSON.stringify(row.ids), [row, i]]),
  );
  need(
    all.size === 2 ** permits.length && claim.table.length === all.size,
    "/table",
    "every permit set must be accounted for exactly once",
  );
  const ids = permits.map((p) => p.id).sort();
  for (let m = 0; m < 2 ** ids.length; m++)
    need(
      all.has(JSON.stringify(ids.filter((_, i) => m & (1 << i)))),
      "/table",
      "a permit set is missing",
    );
  const key = (r) => [r.cost, r.longest ?? 1e9, r.ids.length];
  const before = (a, b) => {
    const x = key(a),
      y = key(b);
    for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
    return order(a.ids, b.ids) < 0 || a.ids.length < b.ids.length;
  };
  const winner = claim.winner === "No guarantee" ? null : claim.winner;
  claim.table.forEach((row, i) => {
    const at = `/table/${i}`;
    const cost = permits
      .filter((p) => row.ids.includes(p.id))
      .reduce((s, p) => s + p.cost, 0);
    need(row.cost === cost, at + "/cost", "wrong cost");
    const losses = [null, ...(claim.courierLoses ? row.ids : [])];
    if (!row.qualifies) {
      need(
        losses.includes(row.failure.lost),
        at + "/failure/lost",
        "impossible loss",
      );
      const kept = row.ids.filter((x) => x !== row.failure.lost);
      walk(doc, changed(rules, permits, kept), row.failure, at + "/failure");
    } else {
      let longest = 0;
      for (const lost of losses) {
        const now = changed(
          rules,
          permits,
          row.ids.filter((x) => x !== lost),
        );
        for (const start of starting(doc))
          try {
            longest = Math.max(
              longest,
              height(doc, now, setOf(doc, start), new Map(), new Set()),
            );
          } catch {
            need(false, at + "/qualifies", "set fails when " + lost + " lost");
          }
      }
      need(row.longest === longest, at + "/longest", "wrong run length");
      need(
        winner && !before(row, winner),
        at,
        "a qualifying set beats the claimed winner",
      );
    }
  });
  if (winner)
    need(
      all.get(JSON.stringify(winner.ids))?.[0].qualifies,
      "/winner",
      "winner does not qualify",
    );
}

function check(source, claim) {
  const doc = JSON.parse(source);
  const digest = createHash("sha256").update(source).digest("hex");
  need(
    claim.charterSha256 === digest,
    "/charterSha256",
    "certificate describes a different charter revision",
  );
  const rules = read(doc);
  if (claim.type === "witness") return walk(doc, rules, claim, "");
  if (claim.type === "plan") return checkPlan(doc, rules, claim);
  if (claim.type === "ranks") {
    need(starting(doc).includes(claim.start), "/start", "not a listed start");
    const memo = new Map();
    try {
      height(doc, rules, setOf(doc, claim.start), memo, new Set());
    } catch (e) {
      need(false, "/start", "some run fails at " + e.message);
    }
    for (const [w, h] of memo)
      need(claim.ranks[w] === h, "/ranks/" + w, "wrong or missing rank");
    need(
      Object.keys(claim.ranks).length === memo.size,
      "/ranks",
      "ranks mention unreachable words",
    );
    return;
  }
  need(
    typeof claim.register === "string" &&
      claim.register.length === doc.letters.length &&
      !/[^01]/.test(claim.register),
    "/register",
    "malformed register",
  );
  const S = new Set(doc.letters.filter((_, i) => claim.register[i] === "1"));
  const fires = (r) =>
    r.yes.every((x) => S.has(x)) && !r.no.some((x) => S.has(x));
  const requested = new Set(rules.filter(fires).map((r) => r.head));
  need(
    doc.letters.every((l) => requested.has(l) === S.has(l)),
    "/register",
    "register is not fixed",
  );
  const surviving = rules.filter((r) => !r.no.some((x) => S.has(x)));
  const derivable = closure(surviving);
  const grounded = [...S].every((l) => derivable.has(l));

  if (claim.type === "support") {
    need(grounded, "/register", "register is not grounded");
    need(Array.isArray(claim.support), "/support", "missing support");
    claim.support.forEach((id, i) => {
      need(
        rules.some((r) => r.id === id),
        `/support/${i}`,
        "unknown rule",
      );
      need(
        surviving.some((r) => r.id === id),
        `/support/${i}`,
        "rule was discarded by the negative tests",
      );
    });
    need(
      same(claim.support, [...new Set(claim.support)].sort()),
      "/support",
      "support must be a sorted list of distinct identifiers",
    );
    need(Array.isArray(claim.derivation), "/derivation", "missing derivation");
    const used = surviving.filter((r) => claim.support.includes(r.id));
    // A letter's derivation round is the first round in which the support can
    // produce it. Anything else is a fabricated round.
    const first = new Map();
    for (let n = 1; ; n++) {
      const ready = used.filter(
        (r) => !first.has(r.head) && r.yes.every((x) => first.has(x)),
      );
      if (!ready.length) break;
      const heads = ready.map((r) => r.head);
      heads.forEach((h) => first.set(h, n));
    }
    const seen = new Set();
    let last = 1;
    claim.derivation.forEach((step, i) => {
      const at = `/derivation/${i}`;
      const r = used.find((q) => q.id === step.rule);
      need(r, at + "/rule", "rule is not part of the support");
      need(r.head === step.letter, at + "/letter", "rule has another head");
      need(first.has(step.letter), at, "circular explanation");
      need(
        step.round === first.get(step.letter) && step.round >= last,
        at + "/round",
        "fabricated derivation round",
      );
      need(
        r.yes.every((x) => first.has(x) && first.get(x) < step.round),
        at,
        "circular or premature explanation",
      );
      need(!seen.has(step.letter), at, "letter already derived");
      seen.add(step.letter);
      last = step.round;
    });
    need(seen.has(claim.letter), "/letter", "selected letter is not derived");
    const k = claim.support.length;
    const ids = surviving.map((r) => r.id).sort();
    const works = (set) =>
      closure(surviving.filter((r) => set.includes(r.id))).has(claim.letter);
    if (k > 0)
      for (const set of choose(ids, k - 1))
        need(!works(set), "/support", "a smaller support exists: " + set);
    for (const set of choose(ids, k)) {
      if (order(set, claim.support) >= 0) break;
      need(!works(set), "/support", "an earlier support of equal size: " + set);
    }
  } else if (claim.type === "unfounded") {
    need(!grounded, "/register", "register is grounded");
    const U = claim.set;
    need(Array.isArray(U) && U.length, "/set", "set must be non-empty");
    U.forEach((l, i) =>
      need(S.has(l), `/set/${i}`, "member is not present in the register"),
    );
    need(
      same(U, [...new Set(U)].sort()),
      "/set",
      "must be sorted and distinct",
    );
    const holds = (set) =>
      rules
        .filter((r) => set.includes(r.head) && fires(r))
        .every((r) => r.yes.some((x) => set.includes(x)));
    rules.forEach((r) => {
      if (U.includes(r.head) && fires(r))
        need(
          r.yes.some((x) => U.includes(x)),
          "/set",
          `rule ${r.id} justifies ${r.head} from outside the set`,
        );
    });
    const present = [...S].sort();
    for (let k = 1; k <= U.length; k++)
      for (const set of choose(present, k)) {
        if (k === U.length && order(set, U) >= 0) break;
        need(!holds(set), "/set", "a smaller or earlier set exists: " + set);
      }
  } else if (claim.type === "no-support") {
    need(grounded, "/register", "register is not grounded");
    need(!derivable.has(claim.letter), "/letter", "a support exists");
  } else need(false, "/type", "unknown claim type");
}

try {
  const [charterFile, claimFile] = process.argv.slice(2);
  check(
    fs.readFileSync(charterFile, "utf8"),
    JSON.parse(fs.readFileSync(claimFile, "utf8")),
  );
  console.log(JSON.stringify({ valid: true }));
} catch (e) {
  console.log(
    JSON.stringify({ valid: false, at: e.at ?? "/", reason: e.message }),
  );
  process.exitCode = 1;
}
