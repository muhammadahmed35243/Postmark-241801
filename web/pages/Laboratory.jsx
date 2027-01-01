import React, { useEffect, useState } from "react";
import * as law from "../../src/law";
import Graph from "../Graph.jsx";
import Why from "../Why.jsx";
import { useAnalysis } from "../useAnalysis";

// Private experiments: nothing here changes a hearing.
export default function Laboratory({ ctx }) {
  const { charter, api } = ctx;
  const program = law.compileDoc(charter);
  const [ids, setIds] = useState([]);
  const [start, setStart] = useState(0);
  const [word, setWord] = useState(null);
  const [job, setJob] = useState(null);
  const analysis = useAnalysis(charter, ids);
  const run = analysis.result?.runs[start];
  useEffect(() => {
    if (!job || ["done", "cancelled", "failed"].includes(job.status)) return;
    const t = setTimeout(
      () => api("api/jobs/" + job.id).then(setJob, () => {}),
      600,
    );
    return () => clearTimeout(t);
  }, [job]);
  const search = async () => {
    const { id } = await api("api/jobs", {});
    setJob(await api("api/jobs/" + id));
  };
  return (
    <>
      <section>
        <h2>Permit experiment</h2>
        {charter.permits.map((p) => (
          <button
            key={p.id}
            aria-pressed={ids.includes(p.id)}
            onClick={() =>
              setIds(
                ids.includes(p.id)
                  ? ids.filter((i) => i !== p.id)
                  : [...ids, p.id].sort(),
              )
            }
          >
            {ids.includes(p.id) ? "☑" : "☐"} {p.id}:{" "}
            {p.add ? "add " + p.add : "cut " + p.cut} ({p.cost})
          </button>
        ))}
        <label>
          Starting register
          <select value={start} onChange={(e) => setStart(+e.target.value)}>
            {charter.starts.map((a, i) => (
              <option key={i} value={i}>
                {i}: {a.join(", ") || "empty"}
              </option>
            ))}
          </select>
        </label>
        <p>
          {analysis.pending
            ? "Computing in a worker…"
            : analysis.result?.passes
              ? "Passes operational review."
              : "Fails operational review."}
        </p>
        {analysis.result &&
          Object.entries(analysis.result.shortest)
            .filter(([, w]) => w)
            .map(([kind, w]) => (
              <p key={kind}>
                Shortest {kind}: start <code>{w.start}</code>,{" "}
                {w.letters.join(" ") || "no delivery"}{" "}
                <button
                  onClick={() => {
                    setStart(
                      charter.starts.findIndex(
                        (a) =>
                          law.word(program, law.mask(program, a)) === w.start,
                      ),
                    );
                    setWord(w.word);
                  }}
                >
                  go to cause
                </button>
              </p>
            ))}
        {run?.ranks && (
          <p>
            Longest run: {run.longest.length} ({run.longest.letters.join(" ")}).
            Closure verified: {String(run.closureVerified)}.
          </p>
        )}
      </section>
      <section>
        <h2>Mayor's pouch (resumable job)</h2>
        <button onClick={search}>Search permits</button>
        {job && (
          <>
            <p role="status">
              {job.status}: {job.evaluated}/{job.total} sets · fencing token{" "}
              {job.fence} · {job.claim}
            </p>
            <progress value={job.evaluated} max={job.total} />
            {job.best && (
              <p>
                Best so far: {job.best.ids.join(" + ") || "empty set"}, cost{" "}
                {job.best.cost}, longest run {job.best.longest}
              </p>
            )}
            {["queued", "running"].includes(job.status) && (
              <button
                onClick={() =>
                  api(`api/jobs/${job.id}/cancel`, {})
                    .then(() => api("api/jobs/" + job.id))
                    .then(setJob)
                }
              >
                Cancel
              </button>
            )}
          </>
        )}
      </section>
      {run && (
        <section>
          <h2>Reachable graph</h2>
          <Graph run={run} selected={word ?? run.start} onSelect={setWord} />
          <h2>Register under the original charter</h2>
          <Why program={program} register={word ?? run.start} />
        </section>
      )}
    </>
  );
}
