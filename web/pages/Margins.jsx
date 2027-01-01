import React, { useState } from "react";
import { visible } from "../../src/orset";
import { Download } from "../Download.jsx";

export default function Margins({ ctx }) {
  const {
    notes,
    ops,
    role,
    id,
    events,
    version,
    online,
    annotate,
    sync,
    syncNote,
  } = ctx;
  const [text, setText] = useState("");
  const at = version ?? events.length;
  const mine = ops.filter((o) => o.hearing === id);
  // the server state merged with this device's unsent operations
  const merged = visible([
    ...notes.map((r) => ({ ...r.payload, actor: r.actor })),
    ...mine
      .filter((o) => o.status === "unsent")
      .map((o) => ({ ...o.payload, actor: o.actor })),
  ]);
  const held = mine.filter((o) => o.status === "unsent" && o.actor !== role);
  return (
    <section>
      <h2>Margin notes on version {at}</h2>
      <p>An annotation never authorises a postal delivery.</p>
      <label>
        Label
        <input
          value={text}
          maxLength={90}
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <button
        disabled={!text.trim() || !role}
        onClick={() => {
          annotate(text.trim(), "add", at, []);
          setText("");
        }}
      >
        Add label
      </button>
      <button disabled={!role || !online} onClick={sync}>
        Send queue
      </button>
      <p role="status">{syncNote}</p>
      {held.length > 0 && (
        <p role="alert">
          {held.length} operation(s) queued by another desk are held; they are
          only sent after that desk signs in.
        </p>
      )}
      <h3>Visible labels</h3>
      {!merged.length && <p>None.</p>}
      {merged.map((n) => (
        <div key={n.version + n.text} className="why">
          v{n.version} · <strong>{n.text}</strong> · by{" "}
          {n.contributors.join(", ")}
          <div>tags: {n.tags.map((t) => t.slice(0, 8)).join(", ")}</div>
          <button
            disabled={!role}
            onClick={() => annotate(n.text, "remove", n.version, n.tags)}
          >
            Remove {n.text}
          </button>
        </div>
      ))}
      {["unsent", "acknowledged", "rejected"].map((status) => (
        <div key={status}>
          <h3>{status}</h3>
          {mine
            .filter((o) => o.status === status)
            .map((o) => (
              <div key={o.tag}>
                {o.payload.op} “{o.payload.text}” v{o.payload.version} ·{" "}
                {o.actor} {o.error}
              </div>
            ))}
        </div>
      ))}
      <Download
        title={id + "-annotations"}
        data={{ visible: merged, operations: mine }}
      />
    </section>
  );
}
