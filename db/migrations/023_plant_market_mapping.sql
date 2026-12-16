-- Plant-to-IEX-portfolio / market endpoint mappings copied from ergOS (plant_market_mapping).
-- Read-only for ergos_view_app, scoped to accessible plants. Safe to re-run.

SET client_min_messages = warning;
BEGIN;

CREATE TABLE IF NOT EXISTS plant_market_mapping (
  id                  integer PRIMARY KEY,
  plant_id            integer NOT NULL REFERENCES plant (plant_id),
  master_endpoint_id  integer NOT NULL,
  portfolio_id        text NOT NULL,
  is_active           boolean NOT NULL,
  created_at          timestamp without time zone NOT NULL DEFAULT now(),
  updated_at          timestamp without time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS plant_market_mapping_plant_idx
  ON plant_market_mapping (plant_id);

ALTER TABLE plant_market_mapping ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON plant_market_mapping FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ergos_view_app') THEN
    GRANT SELECT ON plant_market_mapping TO ergos_view_app;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON plant_market_mapping FROM ergos_view_app;

    DROP POLICY IF EXISTS app_read ON plant_market_mapping;
    CREATE POLICY app_read ON plant_market_mapping FOR SELECT TO ergos_view_app
      USING (plant_id IN (SELECT app_accessible_plant_ids()));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON plant_market_mapping FROM anon, authenticated;
  END IF;
END $$;

COMMIT;
