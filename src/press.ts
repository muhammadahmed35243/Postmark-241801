// The printing press: one durable logical bulletin per dispatch.
import { db, Decision, atomically } from "./store";
import { Dispatch, Bulletin } from "./mail";
import { report, compile } from "./logic";

export function bulletinFor(event: Decision) {
  const s = event.snapshot;
  const r = report(s.letters, compile(s.permits ?? []));
  return {
    hearing: event.hearing,
    version: event.version,
    revision: s.revision ?? null,
    permits: s.permits ?? [],
    bits: r.bits,
    enabled: r.enabled,
    alarm: r.alarm,
    proof: r.proof,
  };
}
// The primary key (dispatch identity) is the promise of one bulletin. A repeat
// delivery only counts itself; the caller acknowledges after this commits.
export function publish(uid: string) {
  // an undefined filter would match an arbitrary row
  if (typeof uid !== "string" || !uid)
    return Promise.resolve("unknown" as const);
  return atomically(async (manager) => {
    const job = await manager.getRepository(Dispatch).findOneBy({ uid });
    if (!job) return "unknown" as const;
    const bulletins = manager.getRepository(Bulletin);
    if (await bulletins.findOneBy({ uid })) {
      await bulletins.increment({ uid }, "deliveries", 1);
      return "duplicate" as const;
    }
    const event = await manager
      .getRepository(Decision)
      .findOneByOrFail({ hearing: job.hearing, version: job.version });
    await bulletins
      .createQueryBuilder()
      .insert()
      .values({
        uid,
        hearing: job.hearing,
        version: job.version,
        summary: bulletinFor(event),
        deliveries: 1,
        trace: job.trace,
      })
      .orIgnore()
      .execute();
    return "stored" as const;
  });
}
// Longest contiguous prefix from version one, and what the first gap means.
export function prefix(stored: number[], decided: number) {
  const have = new Set(stored);
  let highestContiguous = 0;
  while (have.has(highestContiguous + 1)) highestContiguous++;
  const gap = highestContiguous < decided ? highestContiguous + 1 : null;
  return {
    highestStored: stored.length ? Math.max(...stored) : 0,
    highestContiguous,
    decided,
    oldestGap: gap,
    meaning:
      gap === null
        ? "complete: no later decision exists"
        : "processing delay: the decision exists but is not yet printed",
  };
}
export async function edition(hearing: string) {
  const rows = await db
    .getRepository(Bulletin)
    .find({ where: { hearing }, order: { version: "ASC" } });
  const decided = await db.getRepository(Decision).countBy({ hearing });
  const p = prefix(
    rows.map((r) => r.version),
    decided,
  );
  return {
    ...p,
    bulletins: rows.filter((r) => r.version <= p.highestContiguous),
  };
}
