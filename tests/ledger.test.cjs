const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
process.env.DB_FILE = path.join(
  fs.mkdtempSync(path.join(os.tmpdir(), "ledger-")),
  "t.sqlite",
);
delete process.env.DATABASE_URL;
delete process.env.REDIS_URL;
const { db, init, Ledger, Decision } = require("../dist/store");
const { Dispatch } = require("../dist/mail");
const ledger = new Ledger();
const open = { action: "open", version: 0, key: "k1", start: 0 };
let first;

test.before(init);
test.after(() => db.destroy());

test("opening is version one", async () => {
  first = await ledger.apply("h", open, "clerk");
  assert.equal(first.version, 1);
});
test("identical retry returns the original receipt after later decisions", async () => {
  await ledger.apply(
    "h",
    { action: "deliver", version: 1, key: "k2", letter: "BELL" },
    "clerk",
  );
  assert.deepEqual(await ledger.apply("h", open, "clerk"), first);
});
test("same key with a different payload conflicts", () =>
  assert.rejects(
    ledger.apply("h", { ...open, start: 1 }, "clerk"),
    /Key taken/,
  ));
test("same key from another actor conflicts", () =>
  assert.rejects(ledger.apply("h", open, "judge"), /Key taken/));
test("racing decisions advance a version once", async () => {
  const results = await Promise.allSettled(
    ["r1", "r2"].map((key) =>
      ledger.apply(
        "h",
        { action: "deliver", version: 2, key, letter: "VOID" },
        "clerk",
      ),
    ),
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
});
test("rejection leaves journal and dispatch counts unchanged", async () => {
  await assert.rejects(
    ledger.apply("h", { action: "publish", version: 3, key: "bad" }, "judge"),
  );
  assert.equal(await db.getRepository(Decision).count(), 3);
  assert.equal(await db.getRepository(Dispatch).count(), 3);
});
test("historical read reconstructs the earlier view", async () => {
  assert.deepEqual(await ledger.read("h", 1), first);
  assert.equal((await ledger.read("h")).version, 3);
});
