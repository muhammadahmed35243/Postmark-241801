// Relay (outbox to Redis Streams), consumer group and permit-job runner.
import "reflect-metadata";
import { createClient } from "redis";
import { hostname } from "node:os";
import { db } from "./store";
import { Dispatch } from "./mail";
import { publish } from "./press";
import { run as runJob } from "./jobs";

const stream = "postmark:dispatch",
  group = "press";
const CLAIM_AFTER_MS = 30000,
  RETRY_LIMIT = 5;
const consumer = hostname() + "-" + process.pid;
type Entry = { id: string; message: { uid: string } };

async function run() {
  await db.initialize();
  const client = createClient({ url: process.env.REDIS_URL });
  client.on("error", (e) => console.error(e.message));
  await client.connect();
  try {
    await client.xGroupCreate(stream, group, "0", { MKSTREAM: true });
  } catch (e) {
    if (!String(e).includes("BUSYGROUP")) throw e;
  }
  const quarantine = async (item: Entry, reason: string) => {
    await client.xAdd(stream + ":quarantine", "*", {
      uid: String(item.message.uid),
      source: item.id,
      reason,
    });
    await client.xAck(stream, group, item.id);
  };
  for (;;) {
    const repo = db.getRepository(Dispatch);
    for (const row of await repo.find({
      where: { sent: false },
      take: 40,
      order: { version: "ASC" },
    })) {
      // a crash between these two lines repeats the entry, never loses it
      await client.xAdd(stream, "*", { uid: row.uid });
      await repo.update(row.uid, { sent: true });
    }
    const claimed = (await client.xAutoClaim(
      stream,
      group,
      consumer,
      CLAIM_AFTER_MS,
      "0",
      { COUNT: 12 },
    )) as unknown as { messages: (Entry | null)[] };
    const fresh = (await client.xReadGroup(
      group,
      consumer,
      { key: stream, id: ">" },
      { COUNT: 12, BLOCK: 1000 },
    )) as unknown as { messages: Entry[] }[] | null;
    const items = [
      ...claimed.messages.filter((m): m is Entry => m !== null),
      ...(fresh ?? []).flatMap((b) => b.messages),
    ];
    for (const item of items) {
      const [pending] = (await client.xPendingRange(
        stream,
        group,
        item.id,
        item.id,
        1,
      )) as unknown as { deliveriesCounter: number }[];
      if (pending && pending.deliveriesCounter > RETRY_LIMIT) {
        await quarantine(item, "retry limit");
        continue;
      }
      try {
        const outcome = await publish(item.message.uid);
        if (outcome === "unknown") await quarantine(item, "unknown dispatch");
        else await client.xAck(stream, group, item.id); // only after commit
        console.log(
          JSON.stringify({
            uid: item.message.uid,
            offset: item.id,
            consumer,
            outcome,
          }),
        );
      } catch (e) {
        console.error(item.id, (e as Error).message); // stays pending
      }
    }
    await runJob(consumer);
  }
}
run().catch((e) => {
  console.error(e);
  process.exit(1);
});
