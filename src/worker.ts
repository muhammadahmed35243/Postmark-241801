// Relay (outbox to Redis Streams), consumer group and permit-job runner.
import "reflect-metadata";
import { createClient } from "redis";
import { hostname } from "node:os";
import { existsSync } from "node:fs";
import { db } from "./store";
import { Dispatch } from "./mail";
import { publish } from "./press";
import { start } from "./trace";
import { run as runJob } from "./jobs";

const stream = "postmark:dispatch",
  group = "press";
const CLAIM_AFTER_MS = Number(process.env.CLAIM_AFTER_MS) || 30000,
  RETRY_LIMIT = 5;
// Controlled interruptions for the recovery drills; unset in a release.
const fault = process.env.WORKER_FAULT;
const pauseFile = process.env.PAUSE_FILE;
const log = (entry: object) =>
  console.log(JSON.stringify({ consumer, ...entry }));
const consumer = hostname() + "-" + process.pid;
type Entry = { id: string; message: { uid: string; trace?: string } };

async function run() {
  await db.initialize();
  const client = createClient({ url: process.env.REDIS_URL });
  client.on("error", (e) => console.error(e.message));
  await client.connect();
  const ensureGroup = async () => {
    try {
      await client.xGroupCreate(stream, group, "0", { MKSTREAM: true });
    } catch (e) {
      if (!String(e).includes("BUSYGROUP")) throw e;
    }
  };
  await ensureGroup();
  const quarantine = async (item: Entry, reason: string) => {
    await client.xAdd(stream + ":quarantine", "*", {
      uid: String(item.message.uid),
      source: item.id,
      reason,
    });
    await client.xAck(stream, group, item.id);
  };
  const cycle = async () => {
    const repo = db.getRepository(Dispatch);
    for (const row of await repo.find({
      where: { sent: false },
      take: 40,
      order: { version: "ASC" },
    })) {
      // a crash between these two lines repeats the entry, never loses it
      const relay = start("relay", row.trace, { "postmark.dispatch": row.uid });
      const offset = await client.xAdd(stream, "*", {
        uid: row.uid,
        trace: relay.traceparent ?? "",
      });
      relay.span.end();
      log({ step: "relayed", uid: row.uid, offset });
      if (fault === "relay-after-publish") process.exit(3);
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
        if (fault === "pause-before-publish" && pauseFile) {
          log({ step: "paused", uid: item.message.uid, offset: item.id });
          while (!existsSync(pauseFile))
            await new Promise((r) => setTimeout(r, 100));
        }
        const press = start("press.publish", item.message.trace, {
          "postmark.dispatch": String(item.message.uid),
        });
        const outcome = await publish(item.message.uid);
        press.span.setAttribute("postmark.outcome", outcome);
        press.span.end();
        if (fault === "after-commit") {
          log({ step: "committed", uid: item.message.uid, offset: item.id });
          process.exit(3);
        }
        if (outcome === "unknown") await quarantine(item, "unknown dispatch");
        else {
          // only after commit
          const acked = await client.xAck(stream, group, item.id);
          log({ uid: item.message.uid, offset: item.id, outcome, acked });
        }
      } catch (e) {
        console.error(item.id, (e as Error).message); // stays pending
      }
    }
    await runJob(consumer);
  };
  for (;;) {
    try {
      await cycle();
    } catch (e) {
      // lost Redis data removes the group; anything else is retried
      console.error((e as Error).message);
      if (String(e).includes("NOGROUP")) await ensureGroup();
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}
run().catch((e) => {
  console.error(e);
  process.exit(1);
});
