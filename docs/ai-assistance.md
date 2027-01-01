# AI assistance
Claude Code (permitted by exam instruction 1) analysed the starter and wrote most of the interpreter,
service, browser application, tests and documents in this release, and ran the commands recorded in evidence/.

ChatGPT Codex reviewed the exam paper and saved results, prepared the PDF from my writing sample and
checked the submission files. During review, the Quay graph showed a second terminal from the COPY
start. The report now distinguishes this case from the hearing that starts with empty mail.

Independently tested suggestion: "keep only the lexicographically least rule list per derived-letter set"
for minimum supports. It is checked by scripts/checker.cjs, which enumerates rule subsets with its own
parser and closure, and by a seeded brute-force comparison in tests/law.test.cjs. Decision: kept.

Found by testing and corrected: the first checker accepted a derivation with a later round than necessary;
the first browser client could sign itself out when several requests renewed one token at once.
