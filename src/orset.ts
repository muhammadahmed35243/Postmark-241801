// Observed-remove set, pure so the browser can merge pending operations too.
type Operation = "add" | "remove";
type Record = {
  op: Operation | string;
  tag: string;
  text: string;
  version?: number;
  seen?: string[];
  actor?: string;
};
// Observed-remove set: adds and removed tags merge by union, so arrival order,
// duplication and grouping cannot change the result.
export function visible(notes: Record[]) {
  const label = (n: Record) => JSON.stringify([n.version ?? 0, n.text.trim()]);
  const removed = new Set<string>();
  for (const n of notes)
    if (n.op === "remove")
      for (const tag of n.seen ?? []) removed.add(label(n) + tag);
  const out = new Map<
    string,
    { version: number; text: string; tags: string[]; contributors: string[] }
  >();
  for (const n of notes) {
    if (n.op !== "add" || removed.has(label(n) + n.tag)) continue;
    const entry = out.get(label(n)) ?? {
      version: n.version ?? 0,
      text: n.text.trim(),
      tags: [],
      contributors: [],
    };
    if (!entry.tags.includes(n.tag)) entry.tags.push(n.tag);
    if (n.actor && !entry.contributors.includes(n.actor))
      entry.contributors.push(n.actor);
    out.set(label(n), entry);
  }
  return [...out.keys()].sort().map((k) => {
    const e = out.get(k)!;
    return { ...e, tags: e.tags.sort(), contributors: e.contributors.sort() };
  });
}
