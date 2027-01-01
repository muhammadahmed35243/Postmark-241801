import React, { useState } from "react";
import * as law from "../../src/law";
import * as cases from "../../src/cases";
import Why from "../Why.jsx";

// Official trace on the left, a private continuation on the right. The whole
// comparison is in the address; it never writes to the hearing.
export default function Compare({ ctx }) {
  const { charter, events, params, query } = ctx;
  const program = law.compileDoc(charter);
  const [side, setSide] = useState("official");
  if (!events.length) return <section>Open the hearing first.</section>;
  const final = events.at(-1).snapshot;
  const bits = law.effective(program, final.permits ?? []);
  const start = parseInt(events[0].snapshot.trace[0], 2);
  const official = events
    .filter((e) => e.command.action === "deliver")
    .map((e) => e.command.letter);
  const from = Math.min(Number(params.get("from") ?? 0), official.length);
  const extra = (params.get("path") ?? "").split(",").filter(Boolean);
  const index = Number(params.get("i") ?? 0);
  const mine = [...official.slice(0, from), ...extra];
  let words, table, error;
  try {
    words = cases.replay(program, start, mine, bits);
    table = cases.compareTraces(program, start, official, mine, bits);
  } catch (e) {
    error = e.message;
  }
  if (error)
    return (
      <section role="alert">
        {error}{" "}
        <button onClick={() => query({ path: null })}>Reset private run</button>
      </section>
    );
  const here = parseInt(words.at(-1), 2);
  const options = law.names(program, law.requested(bits, here) ^ here);
  const fork = parseInt(words[from], 2);
  const a = official[from],
    b = extra[0];
  const join =
    a && b && a !== b
      ? law.rejoin(
          program,
          fork ^ law.bit(program, a),
          fork ^ law.bit(program, b),
        )
      : undefined;
  const picked = table.rows[index - 1];
  const cell = (c) =>
    c ? `${c.letter}: ${c.before} → ${c.word} (${c.change})` : "—";
  return (
    <>
      <section>
        <h2>Split docket</h2>
        <label>
          Fork after official delivery
          <select
            value={from}
            onChange={(e) => query({ from: e.target.value, path: null })}
          >
            {[0, ...official.map((_, i) => i + 1)].map((i) => (
              <option key={i} value={i}>
                {i} ({words[i] ?? table.rows[i - 1]?.official?.word})
              </option>
            ))}
          </select>
        </label>
        <p>
          Private next delivery:{" "}
          {options.map((l) => (
            <button
              key={l}
              onClick={() => query({ path: [...extra, l].join(",") })}
            >
              {l}
              {extra.length === 0 && l !== a ? " (differs)" : ""}
            </button>
          ))}
          {!options.length && "none: terminal"}
          {extra.length > 0 && (
            <button
              onClick={() =>
                query({ path: extra.slice(0, -1).join(",") || null })
              }
            >
              Undo
            </button>
          )}
        </p>
        <p>
          Common prefix: {table.prefix} deliveries.{" "}
          {join === undefined
            ? "Choose a different first delivery to search for a common register."
            : join
              ? `Earliest common register after the fork: ${join.word} (official side ${join.left.join(", ") || "no step"}; private side ${join.right.join(", ") || "no step"}).`
              : "No common register exists after this fork."}
        </p>
        <div className="narrow">
          <button
            aria-pressed={side === "official"}
            onClick={() => setSide("official")}
          >
            Official
          </button>
          <button
            aria-pressed={side === "private"}
            onClick={() => setSide("private")}
          >
            Private
          </button>
        </div>
        <table className={"split show-" + side}>
          <thead>
            <tr>
              <th>#</th>
              <th>Label</th>
              <th className="official">Official trace</th>
              <th className="private">Private continuation</th>
            </tr>
          </thead>
          <tbody>
            {table.rows.map((r) => (
              <tr key={r.index} aria-selected={index === r.index}>
                <td>
                  <button onClick={() => query({ i: r.index })}>
                    {index === r.index ? "▶ " : ""}
                    {r.index}
                  </button>
                </td>
                <td>{r.label}</td>
                <td className="official">{cell(r.official)}</td>
                <td className="private">{cell(r.private)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <button onClick={() => navigator.clipboard?.writeText(location.href)}>
          Copy comparison address
        </button>
        <p>
          <code>{location.href}</code>
        </p>
      </section>
      {picked?.official && (
        <section>
          <h2>Why could another letter be processed at delivery {index}?</h2>
          {law
            .names(
              program,
              law.requested(bits, parseInt(picked.official.before, 2)) ^
                parseInt(picked.official.before, 2),
            )
            .filter((l) => l !== picked.official.letter)
            .map((l) => (
              <div key={l}>
                <h3>
                  {l} instead of {picked.official.letter}: would give{" "}
                  <code>
                    {law.word(
                      program,
                      parseInt(picked.official.before, 2) ^ law.bit(program, l),
                    )}
                  </code>
                </h3>
                <Why
                  program={program}
                  register={picked.official.before}
                  letter={l}
                />
              </div>
            ))}
          <p>
            Only letters whose requested value differs from their present value
            may be processed.
          </p>
        </section>
      )}
    </>
  );
}
