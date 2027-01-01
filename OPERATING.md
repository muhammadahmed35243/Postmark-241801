# Operating guide

## Local launch (no Docker)

    npm ci
    npm run build
    npm start                      # http://127.0.0.1:3000

Desks: clerk / clerk-local, inspector / inspector-local, judge / judge-local.
The local profile stores one charter in postmark.sqlite and prints bulletins in the same process.
Second charter: CHARTER_FILE=data/mirror.json DB_FILE=mirror.sqlite npm start

## Settings

| Variable | Meaning |
|---|---|
| CHARTER_FILE | active charter (default data/quay.json) |
| DB_FILE / DATABASE_URL | SQL.js file, or PostgreSQL (network profile) |
| REDIS_URL | stream, press workers and historical read cache |
| PRESS=inline | print bulletins in the API process |
| JWT_SECRET | required secret in the network profile |
| RELEASE | shown in X-Release and in logs |
| HOST, PORT | listen address |

## Checks

    npm run check                  # formatting and types
    npm test                       # unit, ledger, stream and PostgreSQL tests
    npm run test:browser           # Edge or Chrome; BROWSER_PATH overrides
    node scripts/experiment.cjs    # healthy and degraded load runs, evidence/load
    node scripts/rehearse-release.cjs

The PostgreSQL tests start their own server from the embedded-postgres package.
The Redis tests run when REDIS_SERVER names a redis-server binary (6.2 or later).
Quarantined dispatches: node scripts/redrive.cjs lists them, node scripts/redrive.cjs <uid> redrives one.

## Interpreter and checker (after npm run build)

    node scripts/office.cjs data/quay.json classify
    node scripts/office.cjs data/quay.json review
    node scripts/office.cjs data/quay.json permits
    node scripts/office.cjs old.json compare new.json
    node scripts/checker.cjs data/quay.json examples/claim-support.json

Other commands are listed at the top of scripts/office.cjs. The checker does not import the interpreter.

## Network profile (full Compose deployment unverified)

    node scripts/setup.cjs
    docker build -t postmark:local .
    docker compose up --no-build -d --wait      # http://127.0.0.1:8080

ops/migrations runs when the database volume is first created. For an existing database:
DATABASE_URL=... npm run migrate

## Health and diagnosis

- GET /health, GET /health/live; /health carries X-Release and X-Request-Id.
- /metrics: postmark_publication_pending and postmark_publication_oldest_seconds.
- Alerts in ops/alerts.yml: ReplicaDown, PublicationStalled.
- Which release answered: curl -si http://HOST/health, then search the logs for the request id.

## Recovery

    npm run reconcile                 # journal against bulletins, and replay
    npm run reconcile -- --rebuild    # print missing bulletins from the journal

- Replica stopped: the other one serves; clients reconnect and read a new snapshot.
- Press stopped: decisions continue, the public edition waits at its last contiguous version.
- Redis lost. Rebuild missing bulletins with `npm run reconcile -- --rebuild` using the original database and charter. See `evidence/redis/redis-lost.json` for the isolated test.
- Release: build once, rehearse hearing behaviour against a copy before promotion. If proof,
  enabled letters or terminal status differ, keep the previous release; the journal is not rewritten.
