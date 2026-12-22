-- Moving a whole account to another device.
--
-- Both tables are new and nothing existing is altered, so a Worker from before
-- this migration keeps working while it is applied.

-- The parts of an account that are not in the append-only log: profile, quests,
-- shadows, titles, gold and the like. Unlike `events` a row here is replaced
-- when it changes. Every write takes a fresh `seq`, which is both the pull
-- cursor and the row's version: a device may only replace the version it last
-- saw, so one that has been in a drawer for a month cannot overwrite the account.
CREATE TABLE IF NOT EXISTS account_state (
  seq         INTEGER PRIMARY KEY AUTOINCREMENT,
  hunter_id   TEXT NOT NULL,
  kind        TEXT NOT NULL,
  row_id      TEXT NOT NULL,
  payload     TEXT NOT NULL,
  updated_at  INTEGER NOT NULL,
  UNIQUE (hunter_id, kind, row_id)
) STRICT;

CREATE INDEX IF NOT EXISTS account_state_hunter_seq ON account_state (hunter_id, seq);

-- One-time codes behind the transfer QR. `payload` is the Hunter Secret
-- encrypted under a key that exists only in the QR, so this table never holds
-- anything that opens an account. One live code per hunter.
CREATE TABLE IF NOT EXISTS transfers (
  hunter_id   TEXT PRIMARY KEY,
  id          TEXT NOT NULL UNIQUE,
  payload     TEXT NOT NULL,
  expires_at  INTEGER NOT NULL
) STRICT;
