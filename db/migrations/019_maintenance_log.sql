-- One-off data fixes that must never run twice record themselves here (e.g. 'meter_timestamp_minus_0530',
-- the 22 Nov 2026 shift of meter timestamps to IST). Created by hand on Supabase at the time; written down here so
-- a database built from these migrations matches. Owner only: the app has no access. Safe to re-run.
SET client_min_messages = warning;
BEGIN;
CREATE TABLE IF NOT EXISTS maintenance_log (
  name    text        PRIMARY KEY,
  ran_at  timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON maintenance_log FROM PUBLIC;
ALTER TABLE maintenance_log ENABLE ROW LEVEL SECURITY;
COMMIT;
