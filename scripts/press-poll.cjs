// Press that polls the outbox in PostgreSQL. Used where Redis is unavailable:
// it exercises the same publish() transaction as the Redis worker.
const { db, init } = require("../dist/store");
const { Dispatch } = require("../dist/mail");
const { publish } = require("../dist/press");
const { run } = require("../dist/jobs");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  await init();
  const repo = db.getRepository(Dispatch);
  for (;;) {
    const rows = await repo.find({ where: { sent: false }, take: 40 });
    for (const row of rows) {
      const outcome = await publish(row.uid);
      console.log(JSON.stringify({ uid: row.uid, outcome, at: Date.now() }));
      await repo.update(row.uid, { sent: true });
    }
    await run("poll-" + process.pid);
    if (!rows.length) await sleep(50);
  }
})();
