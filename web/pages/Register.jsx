import React, { useEffect, useState } from "react";
import * as law from "../../src/law";
import Graph from "../Graph.jsx";
import Why from "../Why.jsx";
import { useAnalysis } from "../useAnalysis";

// One recorded change at a time, with pause and step. No autoplay if the reader
// prefers reduced motion.
function Player({ trace, events }) {
  const [i, set] = useState(0);
  const [playing, play] = useState(false);
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  useEffect(() => {
    if (!playing || i >= trace.length - 1) return play(false);
    const t = setTimeout(() => set(i + 1), 1200);
    return () => clearTimeout(t);
  }, [playing, i, trace.length]);
  const n = Math.min(i, trace.length - 1);
  const letter = events.filter((e) => e.command.action === "deliver")[n - 1]
    ?.command.letter;
  return (
    <section>
      <h2>Recorded changes</h2>
      <p aria-live="polite">
        Delivery {n} of {trace.length - 1}: <code>{trace[n]}</code>
        {letter && ` after ${letter}`}
      </p>
      <button disabled={still} onClick={() => play(!playing)}>
        {playing ? "Pause" : "Play"}
      </button>
      <button onClick={() => set(Math.max(0, n - 1))}>Step back</button>
      <button onClick={() => set(Math.min(trace.length - 1, n + 1))}>
        Step
      </button>
      {still && <p>Reduced motion: use the step buttons.</p>}
    </section>
  );
}
export default function Register({ ctx }) {
  const { charter, events, role, version, params, query, command, busy } = ctx;
  const program = law.compileDoc(charter);
  const live = events.length;
  const pinned = version === null ? live : Math.min(version, live);
  const shown = events.slice(0, pinned);
  const s = shown.at(-1)?.snapshot ?? {
    phase: "Closed",
    letters: [],
    trace: [],
    permits: [],
  };
  const permits = s.permits ?? [];
  const bits = law.effective(program, permits);
  const register = law.word(program, law.mask(program, s.letters));
  const enabled = law
    .names(
      program,
      law.requested(bits, parseInt(register, 2)) ^ parseInt(register, 2),
    )
    .filter(() => s.phase !== "Closed");
  const [start, setStart] = useState(0);
  const [chosen, choose] = useState([]);
  const [ruling, setRuling] = useState("");
  const analysis = useAnalysis(charter, permits);
  const startIndex = s.start ?? start;
  const run = analysis.result?.runs[startIndex];
  const selected = params.get("word") ?? register;
  const letter = params.get("letter");
  useEffect(() => {
    if (live)
      ctx.api(ctx.path + "/ruling").then(
        (r) => setRuling(r.text),
        () => {},
      );
  }, [live]);
  const writable = version === null && !busy && ctx.online;
  let delivery = -1;
  return (
    <>
      <div className="bar">
        <strong>{s.phase}</strong>
        <span>
          decision v{pinned} · delivery {Math.max(0, s.trace.length - 1)}
        </span>
        <code>{register}</code>
        <select
          aria-label="Version"
          value={version ?? ""}
          onChange={(e) =>
            query({ v: e.target.value === "" ? null : e.target.value })
          }
        >
          <option value="">Live register</option>
          {[0, ...events.map((e) => e.version)].map((v) => (
            <option key={v} value={v}>
              Version {v}
            </option>
          ))}
        </select>
      </div>
      {version !== null && live > pinned && (
        <p role="status">
          Pinned view. {live - pinned} newer decision(s) accepted.{" "}
          <button onClick={() => query({ v: null })}>Go live</button>
        </p>
      )}
      <p className="verdict">
        <strong>All possible paths (this start): </strong>
        {!run
          ? "computing…"
          : [
              run.breach && "some run reaches the alarm",
              run.cycle && "some run never ends",
              run.badTerminal && "some run ends unacceptably",
            ]
              .filter(Boolean)
              .join("; ") ||
            `every run ends acceptably within ${run.longest.length} deliveries`}
        {s.cycle &&
          ` · The sealed trace closed a cycle from delivery ${s.cycle.from} to ${s.cycle.to}.`}
      </p>
      <div className="slots">
        {charter.letters.map((x) => (
          <article key={x} className={s.letters.includes(x) ? "on" : ""}>
            <button
              aria-pressed={letter === x}
              onClick={() => query({ letter: x })}
            >
              {x}: why?
            </button>
            <div>{s.letters.includes(x) ? "● Present" : "○ Absent"}</div>
            {s.phase === "Active" && enabled.includes(x) && (
              <button
                disabled={role !== "clerk" || !writable}
                onClick={() => command("deliver", { letter: x })}
              >
                Deliver {x}
              </button>
            )}
          </article>
        ))}
      </div>
      <fieldset disabled={!writable}>
        {role === "clerk" && s.phase === "Closed" && (
          <>
            <select
              aria-label="Opening"
              onChange={(e) => setStart(+e.target.value)}
            >
              {charter.starts.map((a, i) => (
                <option value={i} key={i}>
                  start {i}: {a.join(", ") || "empty"}
                </option>
              ))}
            </select>
            <details>
              <summary>
                Permits pinned at opening: {chosen.join(", ") || "none"}
              </summary>
              {charter.permits.map((p) => (
                <label key={p.id} className="inline">
                  <input
                    type="checkbox"
                    checked={chosen.includes(p.id)}
                    onChange={() =>
                      choose(
                        chosen.includes(p.id)
                          ? chosen.filter((x) => x !== p.id)
                          : [...chosen, p.id],
                      )
                    }
                  />
                  {p.id} ({p.add ? "add " + p.add : "cut " + p.cut})
                </label>
              ))}
            </details>
            <button
              onClick={() =>
                command("open", {
                  start,
                  ...(chosen.length ? { permits: chosen } : {}),
                })
              }
            >
              Open hearing
            </button>
          </>
        )}
        {role === "inspector" && s.phase === "Active" && (
          <button onClick={() => command("seal")}>Seal transcript</button>
        )}
        {role === "judge" && s.phase === "Sealed" && (
          <button onClick={() => command("publish")}>Publish finding</button>
        )}
      </fieldset>
      {letter && (
        <section>
          <h2>Why {letter}?</h2>
          <Why program={program} register={register} letter={letter} />
        </section>
      )}
      <section>
        <h2>Decisions</h2>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                {[
                  "v",
                  "delivery",
                  "before",
                  "legal alternatives",
                  "command",
                  "after",
                  "authority",
                ].map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.map((e, i) => {
                const after = e.snapshot.trace.at(-1);
                const before = i ? shown[i - 1].snapshot.trace.at(-1) : "—";
                if (e.command.action === "open") delivery = 0;
                if (e.command.action === "deliver") delivery++;
                return (
                  <tr key={e.version}>
                    <td>{e.version}</td>
                    <td>{delivery}</td>
                    <td>
                      <code>{before}</code>
                    </td>
                    <td>
                      {i
                        ? law
                            .explain(program, parseInt(before, 2))
                            .changes.join(", ") || "none"
                        : charter.starts.map((a, n) => "start " + n).join(", ")}
                    </td>
                    <td>
                      {e.command.action} {e.command.letter}
                    </td>
                    <td>
                      <button onClick={() => query({ word: after })}>
                        {after}
                      </button>
                    </td>
                    <td>{e.actor}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
      {s.trace.length > 0 && <Player trace={s.trace} events={shown} />}
      {run && (
        <section>
          <h2>Reachable graph from start {startIndex}</h2>
          <Graph
            run={run}
            selected={selected}
            trace={s.trace}
            onSelect={(w) => query({ word: w })}
          />
          <h2>Selected register</h2>
          <Why program={program} register={selected} />
        </section>
      )}
      {analysis.result?.catalogue && (
        <section>
          <h2>Every fixed register: {analysis.result.catalogue.category}</h2>
          {analysis.result.catalogue.fixed.map((f) => (
            <div key={f.word}>
              <code>{f.word}</code>{" "}
              {f.grounded
                ? "grounded"
                : "no origin: " + f.unexplained.join(", ")}
              {s.trace.includes(f.word) ? " · visited by this trace" : ""}
            </div>
          ))}
        </section>
      )}
      {ruling && (
        <section className="printable">
          <h2>Ruling</h2>
          <pre>{ruling}</pre>
          <button onClick={() => print()}>Print ruling</button>
        </section>
      )}
    </>
  );
}
