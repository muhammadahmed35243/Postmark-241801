import React from "react";
import { Download } from "../Download.jsx";

export default function Journal({ ctx }) {
  const { id, events, edition, log, query } = ctx;
  return (
    <>
      <section>
        <h2>Hearing journal</h2>
        <Download title={id} data={events} />
        {events.map((e) => (
          <div key={e.version}>
            <button onClick={() => ctx.go("register", { v: e.version })}>
              v{e.version}
            </button>
            {e.actor} / {e.command.action} {e.command.letter} /{" "}
            <code>{e.snapshot.trace.at(-1)}</code>
          </div>
        ))}
      </section>
      <section>
        <h2>Public edition</h2>
        {edition ? (
          <p>
            Highest contiguous {edition.highestContiguous} · highest stored{" "}
            {edition.highestStored} · decided {edition.decided} · oldest gap{" "}
            {edition.oldestGap ?? "none"} ({edition.meaning})
          </p>
        ) : (
          <p>Not loaded.</p>
        )}
      </section>
      <section>
        <h2>Browser event log</h2>
        <Download
          title={id + "-event-log"}
          data={{
            log,
            timeline: events.map((e) => ({ version: e.version, key: e.key })),
          }}
        />
        {log.map((l, i) => (
          <div key={i}>{l}</div>
        ))}
      </section>
    </>
  );
}
