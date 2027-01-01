// Server adapter over the pure interpreter in law.ts for the active charter.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { BadRequestException } from "@nestjs/common";
import * as law from "./law";
export type { Permit } from "./law";
export type Charter = law.Doc;
const source = readFileSync(
  process.env.CHARTER_FILE || "data/quay.json",
  "utf8",
);
// the accepted revision is identified by the exact original input
export const revision = createHash("sha256").update(source).digest("hex");
export const program = law.compileDoc(JSON.parse(source));
export const charter: Charter = program.doc;
export type Rule = { id: string; head: string; yes: string[]; no: string[] };
const guard = <T>(fn: () => T): T => {
  try {
    return fn();
  } catch (e) {
    if (e instanceof law.Diagnostic) throw new BadRequestException(e.message);
    throw e;
  }
};
const plain = (r: law.Rule): Rule => ({
  id: r.id,
  head: r.head,
  yes: r.body.filter((l) => !l.negated).map((l) => l.name),
  no: r.body.filter((l) => l.negated).map((l) => l.name),
});
export const parse = (line: string) =>
  guard(() => plain(law.parseRule(line, 1, charter.letters)));
export function compile(ids: string[] = []): Rule[] {
  return guard(() =>
    law.effective(program, ids).map((r) => ({
      id: r.id,
      head: law.names(program, r.head)[0],
      yes: law.names(program, r.pos),
      no: law.names(program, r.neg),
    })),
  );
}
export const key = (a: string[]) => law.word(program, law.mask(program, a));
export const decode = (s: string) => law.names(program, parseInt(s, 2));
export function fires(r: Rule, a: string[]) {
  return r.yes.every((x) => a.includes(x)) && r.no.every((x) => !a.includes(x));
}
export function enabled(a: string[], rules: Rule[]) {
  const heads = new Set(rules.filter((r) => fires(r, a)).map((r) => r.head));
  return charter.letters.filter((l) => heads.has(l) !== a.includes(l));
}
export function flip(a: string[], l: string) {
  return charter.letters.filter((x) => a.includes(x) !== (x === l));
}
export function origin(a: string[], rules: Rule[]) {
  // Negative literals are decided against the register, not the partial derivation.
  const alive = rules.filter((r) => r.no.every((x) => !a.includes(x)));
  const layers: string[][] = [];
  let seen: string[] = [];
  for (;;) {
    const next = charter.letters.filter(
      (x) =>
        !seen.includes(x) &&
        alive.some((r) => r.head === x && r.yes.every((y) => seen.includes(y))),
    );
    if (!next.length) break;
    layers.push(next);
    seen = seen.concat(next);
  }
  return { layers, unexplained: a.filter((x) => !seen.includes(x)) };
}
export function report(a: string[], rules: Rule[]) {
  const changes = enabled(a, rules),
    proof = origin(a, rules);
  return {
    bits: key(a),
    enabled: changes,
    proof,
    terminal: changes.length === 0,
    alarm: charter.alarm.every((x) => a.includes(x)),
    goal:
      charter.required.every((x) => a.includes(x)) &&
      !charter.forbidden.some((x) => a.includes(x)),
  };
}
export function explore(start: string[], rules: Rule[] = compile()) {
  const bits = rules.map((r) => ({
    id: r.id,
    head: law.mask(program, [r.head]),
    pos: law.mask(program, r.yes),
    neg: law.mask(program, r.no),
  }));
  const r = law.review(program, law.mask(program, start), bits);
  return { ...r, accepted: r.passes };
}
export function analyse(ids: string[] = []) {
  const rules = compile(ids);
  const fixed = [];
  for (let i = 0; i < 2 ** charter.letters.length; i++) {
    const a = law.names(program, i);
    if (!enabled(a, rules).length) fixed.push(report(a, rules));
  }
  const runs = charter.starts.map((a) => explore(a, rules));
  return { fixed, runs, accepted: runs.every((r) => r.accepted) };
}
export const plan = () => law.plan(program);
