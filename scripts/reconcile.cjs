// Finds skipped versions, repeated transport deliveries and bulletins that
// disagree with their source decision; also replays every hearing.
//   node scripts/reconcile.cjs            report
//   node scripts/reconcile.cjs --rebuild  print missing bulletins first
const { db, init, Decision, Hearing } = require("../dist/store");
const { Bulletin, Dispatch } = require("../dist/mail");
const { publish, bulletinFor } = require("../dist/press");
const { opening, decide } = require("../dist/hearing");

// Replay from the accepted commands alone; report the earliest divergence.
function replay(events) {
  let state = opening();
  for (const e of events) {
    try {
      state = decide(state, e.command, e.actor);
    } catch (error) {
      return { version: e.version, reason: error.message };
    }
    if (
      state.version !== e.version ||
      JSON.stringify(state.trace) !== JSON.stringify(e.snapshot.trace)
    )
      return { version: e.version, reason: "register differs" };
  }
  return null;
}
async function reconcile(rebuild = false) {
  const report = [];
  for (const { id } of await db.getRepository(Hearing).find()) {
    const events = await db
      .getRepository(Decision)
      .find({ where: { hearing: id }, order: { version: "ASC" } });
    if (rebuild)
      for (const e of events) {
        const uid = id + ":" + e.version;
        if (await db.getRepository(Bulletin).findOneBy({ uid })) continue;
        if (!(await db.getRepository(Dispatch).findOneBy({ uid })))
          await db
            .getRepository(Dispatch)
            .insert({ uid, hearing: id, version: e.version, sent: true });
        await publish(uid);
      }
    const bulletins = await db.getRepository(Bulletin).findBy({ hearing: id });
    const byVersion = new Map(bulletins.map((b) => [b.version, b]));
    report.push({
      hearing: id,
      decisions: events.length,
      skipped: events
        .filter((e) => !byVersion.has(e.version))
        .map((e) => e.version),
      repeatedDeliveries: bulletins
        .filter((b) => b.deliveries > 1)
        .map((b) => ({ version: b.version, deliveries: b.deliveries })),
      mismatched: events
        .filter((e) => {
          const b = byVersion.get(e.version);
          return (
            b && JSON.stringify(b.summary) !== JSON.stringify(bulletinFor(e))
          );
        })
        .map((e) => e.version),
      replayDivergence: replay(events),
    });
  }
  return report;
}
module.exports = { reconcile, replay };
if (require.main === module)
  init()
    .then(() => reconcile(process.argv.includes("--rebuild")))
    .then(async (r) => {
      console.log(JSON.stringify(r, null, 2));
      await db.destroy();
      process.exit(
        r.some(
          (h) => h.skipped.length || h.mismatched.length || h.replayDivergence,
        )
          ? 1
          : 0,
      );
    });
