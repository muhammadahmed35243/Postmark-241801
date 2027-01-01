import React, { useRef } from "react";

// Keyboard graph and its equivalent table over one reachable run graph.
// Marks use text and line style as well as colour.
export default function Graph({ run, selected, onSelect, trace = [] }) {
  const refs = useRef({});
  const depth = { [run.start]: 0 };
  for (const w of run.states)
    for (const e of run.edges)
      if (e.from === w && depth[e.to] === undefined) depth[e.to] = depth[w] + 1;
  const layers = [];
  for (const w of run.states) (layers[depth[w]] ??= []).push(w);
  const widest = Math.max(...layers.map((l) => l.length));
  const W = Math.max(360, widest * 150),
    H = layers.length * 100;
  const at = {};
  layers.forEach((row, y) =>
    row.forEach((w, x) => {
      at[w] = { x: (W / (row.length + 1)) * (x + 1), y: y * 100 + 40 };
    }),
  );
  const out = (w) => run.edges.filter((e) => e.from === w);
  const into = (w) => run.edges.filter((e) => e.to === w);
  const terminal = (w) => run.terminals.find((t) => t.word === w);
  const note = (w) => {
    const t = terminal(w),
      steps = trace.flatMap((v, i) => (v === w ? [i] : []));
    return [
      w === run.start ? "start" : "",
      t ? (t.acceptable ? "terminal, acceptable" : "terminal, rejected") : "",
      steps.length ? "trace " + steps.join(",") : "",
    ]
      .filter(Boolean)
      .join("; ");
  };
  const keys = (e, w) => {
    const row = layers[depth[w]];
    const next = {
      ArrowDown: out(w)[0]?.to,
      ArrowUp: into(w)[0]?.from,
      ArrowRight: row[(row.indexOf(w) + 1) % row.length],
      ArrowLeft: row[(row.indexOf(w) + row.length - 1) % row.length],
    }[e.key];
    if (next) {
      e.preventDefault();
      refs.current[next]?.focus();
      onSelect(next);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onSelect(w);
    }
  };
  return (
    <>
      <p>
        Arrow keys: down follows a delivery, up goes back, left and right stay
        level.
      </p>
      {run.states.length <= 64 ? (
        <div className="scroll">
          <svg
            width={W}
            height={H}
            role="group"
            aria-label="Reachable registers"
          >
            <defs>
              <marker
                id="head"
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="7"
                markerHeight="7"
                orient="auto"
              >
                <path d="M0 0L10 5L0 10z" />
              </marker>
            </defs>
            {run.edges.map((e, i) => {
              const a = at[e.from],
                b = at[e.to],
                back = b.y <= a.y;
              const bend = back ? 60 : 0;
              const sy = a.y + (back ? 0 : 18),
                ty = b.y + (back ? 0 : -18),
                sx = a.x + (back ? 44 : 0),
                tx = b.x + (back ? 44 : 0);
              return (
                <g key={i}>
                  <path
                    d={`M${sx} ${sy} Q${(sx + tx) / 2 + bend} ${(sy + ty) / 2} ${tx} ${ty}`}
                    fill="none"
                    stroke="#555"
                    strokeDasharray={back ? "5 4" : undefined}
                    markerEnd="url(#head)"
                  />
                  <text
                    x={(sx + tx) / 2 + bend / 2 + 4}
                    y={(sy + ty) / 2}
                    fontSize="11"
                  >
                    {e.letter}
                  </text>
                </g>
              );
            })}
            {run.states.map((w) => (
              <g
                key={w}
                ref={(n) => (refs.current[w] = n)}
                tabIndex={0}
                role="button"
                aria-pressed={selected === w}
                aria-label={`register ${w} ${note(w)}`}
                onClick={() => onSelect(w)}
                onKeyDown={(e) => keys(e, w)}
                transform={`translate(${at[w].x - 44},${at[w].y - 18})`}
                style={{ cursor: "pointer" }}
              >
                <rect
                  width="88"
                  height="36"
                  rx="4"
                  fill="#fffdf5"
                  stroke="#193d38"
                  strokeWidth={selected === w ? 4 : 1}
                />
                {terminal(w) && (
                  <rect
                    x="4"
                    y="4"
                    width="80"
                    height="28"
                    fill="none"
                    stroke="#193d38"
                  />
                )}
                <text
                  x="44"
                  y="22"
                  textAnchor="middle"
                  fontFamily="monospace"
                  fontSize="11"
                >
                  {w}
                </text>
                <text x="44" y="50" textAnchor="middle" fontSize="10">
                  {note(w)}
                </text>
              </g>
            ))}
          </svg>
        </div>
      ) : (
        <p>{run.states.length} registers: use the table.</p>
      )}
      <div className="scroll">
        <table>
          <caption>Equivalent table</caption>
          <thead>
            <tr>
              <th>Register</th>
              <th>Incoming</th>
              <th>Outgoing</th>
              <th>Marks</th>
            </tr>
          </thead>
          <tbody>
            {run.states.map((w) => (
              <tr key={w} aria-selected={selected === w}>
                <td>
                  <button onClick={() => onSelect(w)}>
                    {selected === w ? "▶ " : ""}
                    {w}
                  </button>
                </td>
                <td>
                  {into(w)
                    .map((e) => `${e.letter} from ${e.from}`)
                    .join(", ") || "—"}
                </td>
                <td>
                  {out(w)
                    .map((e) => `${e.letter} to ${e.to}`)
                    .join(", ") || "—"}
                </td>
                <td>{note(w) || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
