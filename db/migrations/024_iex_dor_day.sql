-- IEX day-ahead obligation report (DOR), one row per plant, market and delivery day, filled by sync/iex_dor.py from the
-- IEX DOR API. Columns match iex_obligation_amount so the savings queries read either the same way. Costs are positive
-- rupees (IEX prints money paid as a minus; the sync flips the sign), as the uploaded reports store them.
-- Read-only for ergos_view_app, scoped to accessible plants. Safe to re-run.

SET client_min_messages = warning;
BEGIN;

CREATE TABLE IF NOT EXISTS iex_dor_day (
  plant_id             integer NOT NULL REFERENCES plant (plant_id),
  market               text NOT NULL,
  delivery_date        date NOT NULL,
  portfolio_id         text NOT NULL,
  energy_rs            numeric(14, 2) NOT NULL DEFAULT 0,
  nldc_application_rs  numeric(14, 2) NOT NULL DEFAULT 0,
  ctu_rs               numeric(14, 2) NOT NULL DEFAULT 0,
  nldc_scheduling_rs   numeric(14, 2) NOT NULL DEFAULT 0,
  stu_rs               numeric(14, 2) NOT NULL DEFAULT 0,
  distribution_rs      numeric(14, 2) NOT NULL DEFAULT 0,
  other_rs             numeric(14, 2) NOT NULL DEFAULT 0,
  sldc_rs              numeric(14, 2) NOT NULL DEFAULT 0,
  fees_rs              numeric(14, 2) NOT NULL DEFAULT 0,
  gst_rs               numeric(14, 2) NOT NULL DEFAULT 0,
  total_rs             numeric(14, 2) NOT NULL DEFAULT 0,
  buy_mwh              numeric(14, 4) NOT NULL DEFAULT 0,
  sell_mwh             numeric(14, 4) NOT NULL DEFAULT 0,
  traded_mwh           numeric(14, 4) NOT NULL DEFAULT 0,
  fetched_at           timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY (plant_id, market, delivery_date)
);

CREATE INDEX IF NOT EXISTS iex_dor_day_date_idx ON iex_dor_day (delivery_date);

ALTER TABLE iex_dor_day ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON iex_dor_day FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ergos_view_app') THEN
    GRANT SELECT ON iex_dor_day TO ergos_view_app;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON iex_dor_day FROM ergos_view_app;

    DROP POLICY IF EXISTS app_read ON iex_dor_day;
    CREATE POLICY app_read ON iex_dor_day FOR SELECT TO ergos_view_app
      USING (plant_id IN (SELECT app_accessible_plant_ids()));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON iex_dor_day FROM anon, authenticated;
  END IF;
END $$;

COMMIT;
