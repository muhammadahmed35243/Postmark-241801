// Resumable permit search with a lease and an increasing fencing token.
import { randomUUID } from "node:crypto";
import { db, Job, atomically, url } from "./store";
import * as law from "./law";
import { charter, revision } from "./logic";

export async function submit(actor: string, options: law.PlanOptions) {
  const search = law.planner(law.compileDoc(charter), options);
  const id = randomUUID();
  await db.getRepository(Job).insert({
    id,
    actor,
    status: "queued",
    charter,
    revision,
    options,
    cursor: 0,
    total: search.total,
    rows: [],
    leaseOwner: null,
    leaseUntil: 0,
    fence: 0,
    failure: null,
  } as any);
  return { id, statusUrl: "/api/jobs/" + id };
}
const locked = url ? { lock: { mode: "pessimistic_write" as const } } : {};
export function claim(owner: string, ttl = 5000, now = Date.now()) {
  return atomically(async (manager) => {
    const repo = manager.getRepository(Job);
    const open = await repo.find({
      where: [{ status: "queued" }, { status: "running" }],
      ...locked,
    });
    const job = open.find((j) => j.status === "queued" || j.leaseUntil < now);
    if (!job) return null;
    job.status = "running";
    job.leaseOwner = owner;
    job.leaseUntil = now + ttl;
    job.fence++;
    await repo.save(job);
    return { id: job.id, fence: job.fence, cursor: job.cursor };
  });
}
// Progress is accepted only from the current holder, with the current token,
// continuing from the stored position.
export function advance(
  id: string,
  owner: string,
  fence: number,
  from: number,
  batch = 16,
  ttl = 5000,
) {
  return atomically(async (manager) => {
    const repo = manager.getRepository(Job);
    const job = await repo.findOne({ where: { id }, ...locked });
    if (!job) return { accepted: false as const, reason: "unknown job" };
    const reason =
      job.status !== "running"
        ? "job is " + job.status
        : job.leaseOwner !== owner || job.fence !== fence
          ? "stale fencing token"
          : job.cursor !== from
            ? "position already advanced"
            : null;
    if (reason) return { accepted: false as const, reason };
    const search = law.planner(law.compileDoc(job.charter), job.options);
    const end = Math.min(job.total, job.cursor + batch);
    const rows = [...job.rows];
    for (let m = job.cursor; m < end; m++) rows.push(search.evaluate(m));
    job.rows = rows;
    job.cursor = end;
    job.leaseUntil = Date.now() + ttl;
    if (end === job.total) job.status = "done";
    await repo.save(job);
    return { accepted: true as const, cursor: end, done: end === job.total };
  });
}
// Completion wins a race with cancellation: a finished job stays finished.
export function cancel(id: string) {
  return atomically(async (manager) => {
    const repo = manager.getRepository(Job);
    const job = await repo.findOne({ where: { id }, ...locked });
    if (!job) return null;
    if (job.status === "queued" || job.status === "running") {
      job.status = "cancelled";
      await repo.save(job);
    }
    return job.status;
  });
}
export async function status(id: string) {
  const job = await db.getRepository(Job).findOneBy({ id });
  if (!job) return null;
  const best =
    (job.rows as law.Row[])
      .filter((r) => r.qualifies)
      .sort(law.compareRows)[0] ?? null;
  return {
    id,
    status: job.status,
    revision: job.revision,
    options: job.options,
    evaluated: job.cursor,
    total: job.total,
    fence: job.fence,
    best,
    failure: job.failure,
    claim:
      job.status === "done"
        ? best
          ? "proved optimum"
          : "proved impossible"
        : best
          ? "known feasible set; optimality not proved"
          : "undecided",
  };
}
export async function run(owner: string, pause = 0) {
  const lease = await claim(owner);
  if (!lease) return false;
  let from = lease.cursor;
  try {
    for (;;) {
      const step = await advance(lease.id, owner, lease.fence, from);
      if (!step.accepted || step.done) break;
      from = step.cursor;
      await new Promise((r) => setTimeout(r, pause));
    }
  } catch (e) {
    await db
      .getRepository(Job)
      .update(lease.id, { status: "failed", failure: String(e).slice(0, 300) });
  }
  return true;
}
