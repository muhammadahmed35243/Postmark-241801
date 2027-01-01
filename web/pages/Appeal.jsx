import React, { useEffect, useState } from "react";
import { Download } from "../Download.jsx";

// Prediction first, computation second. The recorded input never changes.
export default function Appeal({ ctx }) {
  const { api, charter } = ctx;
  const original = JSON.stringify(charter, null, 2);
  const [form, set] = useState({
    oldSource: original,
    newSource: original,
    conclusion: "winner",
    expected: "same",
    reason: "",
  });
  const [rows, setRows] = useState([]);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const load = () =>
    api("api/appeal/predictions").then(setRows, (e) => setError(e.message));
  useEffect(() => {
    load();
  }, []);
  const act = (fn) => async () => {
    setError("");
    try {
      await fn();
      await load();
    } catch (e) {
      setError(e.message);
    }
  };
  const field = (name) => ({
    value: form[name],
    onChange: (e) => set({ ...form, [name]: e.target.value }),
  });
  return (
    <>
      <section>
        <h2>Record a prediction</h2>
        <div className="columns">
          <label>
            Original charter
            <textarea rows={12} {...field("oldSource")} />
          </label>
          <label>
            Changed charter
            <textarea rows={12} {...field("newSource")} />
          </label>
        </div>
        <label>
          Conclusion
          <select {...field("conclusion")}>
            {["category", "fixed", "grounded", "operational", "winner"].map(
              (c) => (
                <option key={c}>{c}</option>
              ),
            )}
          </select>
        </label>
        <label>
          It
          <select {...field("expected")}>
            <option>same</option>
            <option>changes</option>
          </select>
        </label>
        <label>
          Reason
          <input {...field("reason")} />
        </label>
        <button
          disabled={!form.reason.trim()}
          onClick={act(() => api("api/appeal/predictions", form))}
        >
          Freeze prediction
        </button>
        <p role="alert">{error}</p>
      </section>
      {rows.map((p) => (
        <section key={p.id}>
          <h2>
            {p.input.conclusion} {p.input.expected}
          </h2>
          <p>
            {p.at} · {p.actor} · {p.input.reason}
          </p>
          {!p.result ? (
            <button
              onClick={act(() => api(`api/appeal/predictions/${p.id}/run`, {}))}
            >
              Run the changed case
            </button>
          ) : (
            <>
              <p>
                <strong>
                  Prediction {p.result.predictionHeld ? "held" : "did not hold"}
                  .
                </strong>{" "}
                Changed: {p.result.changed.join(", ") || "nothing"}
              </p>
              <pre>
                {JSON.stringify(
                  {
                    before: p.result.before,
                    after: p.result.after,
                    firstRegister: p.result.firstRegister,
                    firstCost: p.result.firstCost,
                  },
                  null,
                  2,
                )}
              </pre>
              {p.corrections.map((c, i) => (
                <p key={i}>Correction: {c.text}</p>
              ))}
              <label>
                Correction
                <input value={note} onChange={(e) => setNote(e.target.value)} />
              </label>
              <button
                disabled={!note.trim()}
                onClick={act(async () => {
                  await api(`api/appeal/predictions/${p.id}/corrections`, {
                    text: note,
                  });
                  setNote("");
                })}
              >
                Append correction
              </button>
              <Download title={"appeal-" + p.id} data={p} />
            </>
          )}
        </section>
      ))}
    </>
  );
}
