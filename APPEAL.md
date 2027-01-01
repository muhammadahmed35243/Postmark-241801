# Live appeal: commands and places

Record first: open the Appeal page, paste the changed charter, choose a conclusion, freeze, then run.
Command line: node scripts/office.cjs old.json compare new.json

| Examiner asks | Do this |
|---|---|
| Change a rule, start or permit price | Appeal page; it shows the first differing register or cost row |
| Smallest charter refuting a claim | node scripts/office.cjs data/quay.json refute fixed-is-grounded (also terminal-is-grounded, grounded-means-halting, or your own predicate.js exporting (P, law) => boolean) |
| One permit immune to loss | POST /api/jobs {"immune":["A"]}; engine option in law.planner |
| Exclude a starting word | POST /api/jobs {"excluded":["01000000"]} |
| Comparison of two pinned words | Register page ?word= and ?v=; Compare page |
| Keyboard route from witness to cause | Laboratory "go to cause", then arrow keys in the graph |
| Contributions hidden by a merge | Margins export lists every record; web/pages/Margins.jsx renders contributors |
| Replica lost / consumer stopped | npm run reconcile; journal page event log; /metrics publication gauges |
| Which release answered | curl -si http://HOST/health (X-Release, X-Request-Id) |

For a change request: git switch -c appeal, write the failing test first in tests/, then change, then npm test.
