// Puts quarantined dispatches back on the stream under their original identity.
//   node scripts/redrive.cjs            list
//   node scripts/redrive.cjs <uid>      redrive one
const { createClient } = require("redis");
const stream = "postmark:dispatch";

async function redrive(url, uid) {
  const client = createClient({ url });
  await client.connect();
  try {
    const rows = await client.xRange(stream + ":quarantine", "-", "+");
    if (!uid) return rows.map((r) => ({ offset: r.id, ...r.message }));
    const found = rows.filter((r) => r.message.uid === uid);
    for (const r of found) {
      await client.xAdd(stream, "*", { uid });
      await client.xDel(stream + ":quarantine", r.id);
    }
    return { uid, redriven: found.length };
  } finally {
    await client.quit();
  }
}
module.exports = { redrive };
if (require.main === module)
  redrive(process.env.REDIS_URL, process.argv[2]).then((r) =>
    console.log(JSON.stringify(r, null, 2)),
  );
