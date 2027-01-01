// Applies ops/migrations in order, once each, every file in its own transaction.
const fs = require("node:fs");
const path = require("node:path");
const { Client } = require("pg");
async function migrate(url, upTo = "zzz") {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations (name varchar PRIMARY KEY)",
    );
    const dir = path.join(__dirname, "..", "ops", "migrations");
    const applied = [];
    for (const name of fs.readdirSync(dir).sort()) {
      if (name > upTo) break;
      const done = await client.query(
        "SELECT 1 FROM schema_migrations WHERE name=$1",
        [name],
      );
      if (done.rowCount) continue;
      await client.query("BEGIN");
      await client.query(fs.readFileSync(path.join(dir, name), "utf8"));
      await client.query("INSERT INTO schema_migrations VALUES ($1)", [name]);
      await client.query("COMMIT");
      applied.push(name);
    }
    return applied;
  } finally {
    await client.end();
  }
}
module.exports = { migrate };
if (require.main === module)
  migrate(process.env.DATABASE_URL).then((a) => console.log("applied", a));
