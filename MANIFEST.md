# Manifest

Release identifier: 241801-final-2027-01-01
Student: Muhammad Ahmed (241801)

Private repository: https://github.com/muhammadahmed35243/Postmark-241801
Demo deployment (one API and PostgreSQL, health check only): https://postmark-241801.onrender.com

| Item | Location |
|---|---|
| Report | 241801-report.pdf |
| Source | src/, web/, scripts/ |
| Lockfile | package-lock.json |
| Synthetic data and charter examples | data/, examples/ |
| Migrations | ops/migrations/ |
| Tests and fixtures | tests/ |
| Independent checker | scripts/checker.cjs |
| API contract, Postman collection | ops/openapi.json, ops/Postmark.postman_collection.json |
| Deployment | Dockerfile, compose.yaml, ops/, .github/workflows/release.yml |
| Guides and records | README.md, OPERATING.md, docs/ |

## Evidence

| Subject | Location |
|---|---|
| Test and browser results | evidence/test-results.txt, evidence/browser-results.txt |
| Classification, review, permits, canonical forms | evidence/quay-*.json, evidence/mirror-*.json |
| Exhibits A1 and A2 | evidence/a1-*.json, evidence/a2-*.json, evidence/forks.json |
| Claims and checker verdicts | evidence/claims/, evidence/checker-verdicts.txt |
| Counterexample search | evidence/refute-*.json |
| Hearings | evidence/hearing-*.json, evidence/ferry-*.json |
| Screenshots, partition, missing interval | evidence/browser/ |
| Report screenshots and captions | 241801-report.pdf, pages 8–13 |
| Local PostgreSQL run on two API processes at revision f9239d7 | evidence/local-run/ |
| Redis recovery, duplicate delivery, quarantine and cache checks | evidence/redis/ |
| Database, fencing, publication | evidence/service/ |
| Accepted charter revisions (original and canonical) | revisions/ |
| Load runs | evidence/load/ |
| Release rehearsal | evidence/release-rehearsal.json |
| Dependency audit and SBOM | evidence/dependency-audit.txt, evidence/sbom.json |

The Redis and PostgreSQL tests ran separately from a full Compose deployment. The full stack, alerts and release workflow still require verification.
