import React from "react";
import * as law from "../src/law";

// Source-level explanation of one register, optionally focused on a letter.
export default function Why({ program, register, letter }) {
  const S = parseInt(register, 2);
  const x = law.explain(program, S);
  const fixed = x.requested === x.word;
  const g = law.ground(program, S);
  const rows = x.letters.filter((l) => !letter || l.letter === letter);
  return (
    <div>
      <p>
        At <code>{register}</code>:{" "}
        {x.changes.length
          ? "available changes " + x.changes.join(", ")
          : "no change available"}
        .
      </p>
      {rows.map((l) => (
        <div key={l.letter} className="why">
          <strong>{l.letter}</strong> is {l.present ? "present" : "absent"},
          requested {l.requested ? "present" : "absent"}.
          {!l.rules.length && " No rule, so it is requested absent."}
          {l.rules.map((r) => (
            <div key={r.id}>
              <code>{r.source}</code>{" "}
              {r.fires ? "applies" : "blocked by " + r.blockers.join(", ")}
            </div>
          ))}
          {fixed && l.present && (
            <div>
              Origin:{" "}
              {g.rounds.find((o) => o.letter === l.letter)
                ? "round " +
                  g.rounds.find((o) => o.letter === l.letter).round +
                  " by " +
                  g.rounds.find((o) => o.letter === l.letter).rules.join(", ")
                : "none; it is only justified circularly"}
            </div>
          )}
        </div>
      ))}
      <p>
        {!fixed
          ? "Not a fixed register, so authorship is not tested."
          : g.grounded
            ? "Fixed and grounded."
            : "Fixed but ungrounded: " + g.unexplained.join(", ")}
      </p>
    </div>
  );
}
