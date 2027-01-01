-- Upgrades the starter schema, including a database with published hearings.
CREATE TABLE IF NOT EXISTS revision (sha256 varchar PRIMARY KEY, source text NOT NULL, actor varchar NOT NULL);
CREATE TABLE IF NOT EXISTS receipt (
  hearing varchar NOT NULL REFERENCES hearing(id), key varchar NOT NULL, actor varchar NOT NULL,
  command text NOT NULL, response text NOT NULL, "at" varchar NOT NULL,
  PRIMARY KEY (hearing, key)
);
-- earlier decisions keep their retry guarantee
INSERT INTO receipt (hearing, key, actor, command, response, "at")
  SELECT hearing, key, actor, command, snapshot, "at" FROM decision
  ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS session (
  sid varchar PRIMARY KEY, actor varchar NOT NULL, refresh varchar NOT NULL,
  revoked boolean NOT NULL, expires integer NOT NULL
);
CREATE TABLE IF NOT EXISTS job (
  id varchar PRIMARY KEY, actor varchar NOT NULL,
  status varchar NOT NULL CHECK (status IN ('queued','running','done','cancelled','failed')),
  charter text NOT NULL, revision varchar NOT NULL, options text NOT NULL,
  "cursor" integer NOT NULL CHECK ("cursor" >= 0), total integer NOT NULL, "rows" text NOT NULL,
  "leaseOwner" varchar, "leaseUntil" double precision NOT NULL, fence integer NOT NULL, failure varchar
);
CREATE TABLE IF NOT EXISTS prediction (
  id varchar PRIMARY KEY, actor varchar NOT NULL, "at" varchar NOT NULL,
  input text NOT NULL, result text, corrections text NOT NULL
);
ALTER TABLE bulletin ADD COLUMN IF NOT EXISTS deliveries integer NOT NULL DEFAULT 1;
CREATE UNIQUE INDEX IF NOT EXISTS dispatch_decision ON dispatch (hearing, version);
CREATE UNIQUE INDEX IF NOT EXISTS bulletin_decision ON bulletin (hearing, version);
