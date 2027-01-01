import React, { useRef, useState } from "react";
import * as law from "../../src/law";

// Live preview with the same interpreter as the server and the command line.
export default function Editor({ ctx }) {
  const [source, setSource] = useState(JSON.stringify(ctx.charter, null, 2));
  const [register, setRegister] = useState(
    "0".repeat(ctx.charter.letters.length),
  );
  const [message, setMessage] = useState("");
  const [accepted, setAccepted] = useState([]);
  const box = useRef();
  let program, view, graph, error;
  try {
    program = law.compileDoc(JSON.parse(source));
    graph = law.dependencies(program);
    view = law.explain(program, law.fromWord(program, register));
  } catch (e) {
    error = e.message;
  }
  // move from a dependency edge to its source expression
  const show = (edge) => {
    const at = source.indexOf(edge.source);
    if (at < 0) return;
    const from = at + edge.position - 1;
    box.current.focus();
    box.current.setSelectionRange(
      from,
      from + edge.from.length + (edge.sign === "negative"),
    );
  };
  const compare = async () => {
    try {
      const server = await ctx.api("api/preview", { source });
      const bits = law.toBits(program);
      const differ = server.requested.filter(
        (w, S) => w !== law.word(program, law.requested(bits, S)),
      ).length;
      setMessage(
        `Browser and server compared on ${server.requested.length} registers: ${differ} differ.`,
      );
    } catch (e) {
      setMessage(e.message);
    }
  };
  const submit = async () => {
    try {
      const { sha256 } = await ctx.api("api/revisions", { source });
      setAccepted([...accepted, sha256]);
      setMessage("Accepted revision " + sha256);
    } catch (e) {
      setMessage(
        "Rejected: " + e.message + ". Accepted revisions are unchanged.",
      );
    }
  };
  return (
    <section>
      <h2>Charter editor</h2>
      <label>
        Source
        <textarea
          ref={box}
          rows={16}
          value={source}
          onChange={(e) => setSource(e.target.value)}
        />
      </label>
      <label>
        Register word
        <input value={register} onChange={(e) => setRegister(e.target.value)} />
      </label>
      {error && <p role="alert">Rejected: {error}</p>}
      <button disabled={!program} onClick={compare}>
        Compare with server
      </button>
      <button onClick={submit}>Submit revision</button>
      <p role="status">{message}</p>
      {accepted.length > 0 && (
        <p>
          Last accepted revision: <code>{accepted.at(-1)}</code>
        </p>
      )}
      {view && (
        <>
          <p>
            Requested <code>{view.requested}</code> · available changes:{" "}
            {view.changes.join(", ") || "none"}
          </p>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Letter</th>
                  <th>Requested</th>
                  <th>Rules</th>
                </tr>
              </thead>
              <tbody>
                {view.letters.map((l) => (
                  <tr key={l.letter}>
                    <th>{l.letter}</th>
                    <td>{l.requested ? "present" : "absent"}</td>
                    <td>
                      {l.rules.map((r) => (
                        <div key={r.id}>
                          <code>{r.source}</code>{" "}
                          {r.fires
                            ? "applies"
                            : "blocked by " + r.blockers.join(", ")}
                        </div>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <h2>Dependencies</h2>
          <p>
            Components:{" "}
            {graph.components
              .map(
                (c) =>
                  "{" +
                  c.letters.join(", ") +
                  "}" +
                  (c.cyclic ? " cyclic" : ""),
              )
              .join(" · ")}
          </p>
          {graph.edges.map((e, i) => (
            <button key={i} onClick={() => show(e)}>
              {e.from} {e.sign === "positive" ? "→ (+)" : "⇢ (not)"} {e.to} ·{" "}
              {e.rule}
            </button>
          ))}
        </>
      )}
    </section>
  );
}
