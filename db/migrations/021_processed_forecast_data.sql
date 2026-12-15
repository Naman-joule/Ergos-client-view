-- 15-minute load and generation forecasts copied from ergOS (where the source table is spelled
-- `proccessed_forecast_data`) by the fast-tier sync every 15 minutes.
-- Read-only for ergos_view_app, scoped to accessible plants and active mapped solar generators
-- (matching plant_processed_meter_data). Safe to re-run.

SET client_min_messages = warning;
BEGIN;

CREATE TABLE IF NOT EXISTS processed_forecast_data (
  id             bigint PRIMARY KEY,
  "timestamp"    timestamptz NOT NULL,
  date           date NOT NULL,
  block          integer NOT NULL CHECK (block BETWEEN 1 AND 96),
  value          double precision NOT NULL,
  flags          varchar(50) NOT NULL,
  plant_id       integer NOT NULL REFERENCES plant (plant_id),
  created_at     timestamptz DEFAULT now(),
  updated_at     timestamptz DEFAULT now(),
  model_name     varchar(50),
  forecast_type  varchar(50),
  UNIQUE (date, plant_id, block, forecast_type)
);

CREATE INDEX IF NOT EXISTS processed_forecast_data_plant_date_idx
  ON processed_forecast_data (plant_id, date);

ALTER TABLE processed_forecast_data ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON processed_forecast_data FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ergos_view_app') THEN
    GRANT SELECT ON processed_forecast_data TO ergos_view_app;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON processed_forecast_data FROM ergos_view_app;

    DROP POLICY IF EXISTS app_read ON processed_forecast_data;
    CREATE POLICY app_read ON processed_forecast_data FOR SELECT TO ergos_view_app
      USING (
        plant_id IN (SELECT app_accessible_plant_ids())
        OR plant_id IN (
          SELECT m.source_plant_id FROM plant_gen_con_mapping m
          WHERE m.is_active AND m.target_plant_id IN (SELECT app_accessible_plant_ids())
        )
      );
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON processed_forecast_data FROM anon, authenticated;
  END IF;
END $$;

COMMIT;
