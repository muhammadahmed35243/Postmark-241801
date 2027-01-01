import {
  BadRequestException,
  ForbiddenException,
  ConflictException,
} from "@nestjs/common";
import {
  IsInt,
  IsString,
  IsIn,
  Matches,
  IsOptional,
  Length,
  Min,
  IsArray,
  ArrayMaxSize,
  ArrayUnique,
} from "class-validator";
import {
  charter,
  compile,
  enabled,
  flip,
  key,
  report,
  revision,
} from "./logic";
export class Login {
  @IsIn(["clerk", "inspector", "judge"]) name!: string;
  @IsString() @Length(8, 120) password!: string;
}
export class Command {
  @Matches(/^[A-Za-z0-9_-]{1,80}$/) key!: string;
  @IsInt() @Min(0) version!: number;
  @IsIn(["open", "deliver", "seal", "publish"]) action!: string;
  @IsOptional() @IsInt() @Min(0) start?: number;
  @IsOptional() @IsString() letter?: string;
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @ArrayUnique()
  @IsString({ each: true })
  permits?: string[];
}
export type State = {
  phase: string;
  version: number;
  letters: string[];
  trace: string[];
  start?: number;
  revision?: string;
  permits?: string[];
  cycle?: { from: number; to: number } | null;
};
export function opening(): State {
  return { phase: "Closed", version: 0, letters: [], trace: [] };
}
// Is every step of the recorded path a legal delivery from the recorded start?
export function faithful(s: State) {
  const rules = compile(s.permits ?? []);
  let word = [...(charter.starts[s.start ?? 0] ?? [])];
  if (key(word) !== s.trace[0]) return false;
  for (const next of s.trace.slice(1)) {
    const letter = enabled(word, rules).find(
      (l) => key(flip(word, l)) === next,
    );
    if (!letter) return false;
    word = flip(word, letter);
  }
  return key(word) === key(s.letters);
}
export function decide(before: State, c: Command, actor: string) {
  if (
    actor !==
    (c.action === "seal"
      ? "inspector"
      : c.action === "publish"
        ? "judge"
        : "clerk")
  )
    throw new ForbiddenException(
      `The ${actor} desk may not ${c.action} a hearing`,
    );
  if (c.start !== undefined && c.action !== "open")
    throw new BadRequestException("start belongs to open only");
  if (c.permits !== undefined && c.action !== "open")
    throw new BadRequestException("permits belong to open only");
  if (c.letter !== undefined && c.action !== "deliver")
    throw new BadRequestException("letter belongs to deliver only");
  if (before.version !== c.version)
    throw new ConflictException("Refresh the hearing");
  if (before.revision && before.revision !== revision)
    throw new ConflictException(
      "Hearing is pinned to another charter revision",
    );
  const s = structuredClone(before);
  if (c.action === "open" && s.phase === "Closed") {
    const a = charter.starts[c.start ?? 0];
    if (!a) throw new BadRequestException("Unknown start");
    const permits = [...(c.permits ?? [])].sort();
    compile(permits);
    s.start = c.start ?? 0;
    s.permits = permits;
    s.revision = revision;
    s.letters = charter.letters.filter((l) => a.includes(l));
    s.trace = [key(a)];
    s.phase = "Active";
  } else if (c.action === "deliver" && s.phase === "Active") {
    if (
      !c.letter ||
      !enabled(s.letters, compile(s.permits ?? [])).includes(c.letter)
    )
      throw new BadRequestException("No change available");
    s.letters = flip(s.letters, c.letter);
    s.trace.push(key(s.letters));
  } else if (c.action === "seal" && s.phase === "Active") {
    const last = s.trace.length - 1;
    const earlier = s.trace.indexOf(s.trace[last]);
    if (enabled(s.letters, compile(s.permits ?? [])).length && earlier === last)
      throw new ConflictException("Hearing still active");
    s.cycle = earlier < last ? { from: earlier, to: last } : null;
    s.phase = "Sealed";
  } else if (c.action === "publish" && s.phase === "Sealed") {
    if (!faithful(s))
      throw new ConflictException("The transcript does not follow the law");
    s.phase = "Published";
  } else throw new ConflictException("Unavailable transition");
  s.version++;
  return s;
}
export function view(s: State) {
  return {
    ...s,
    ...report(s.letters, compile(s.permits ?? [])),
    title: charter.title,
    deliveries: Math.max(0, s.trace.length - 1),
  };
}
