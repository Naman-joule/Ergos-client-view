-- IEX day-ahead obligation report (DOR), one row per plant, market, delivery day and 15-minute block, filled by
-- sync/iex_dor.py. Only blocks with a purchase or a sale are stored. buy_mw / sell_mw are the block's MW (x 0.25 = MWh);
-- buy_rs is what was paid for the purchase and sell_rs what was received for the sale, both positive rupees.
-- buyRows (web/lib/queries/exchange.ts) reads the purchases from here, so the daily charts and savings use the same
-- blocks as the DOR. Read-only for ergos_view_app, scoped to accessible plants. Safe to re-run.

SET client_min_messages = warning;
BEGIN;

CREATE TABLE IF NOT EXISTS iex_dor_block (
  plant_id        integer NOT NULL REFERENCES plant (plant_id),
  market          text NOT NULL,
  delivery_date   date NOT NULL,
  block_no        smallint NOT NULL CHECK (block_no BETWEEN 1 AND 96),
  portfolio_id    text NOT NULL,
  buy_mw          numeric(12, 4) NOT NULL DEFAULT 0,
  sell_mw         numeric(12, 4) NOT NULL DEFAULT 0,
  rate_rs_mwh     numeric(14, 2),
  buy_rs          numeric(14, 2) NOT NULL DEFAULT 0,
  sell_rs         numeric(14, 2) NOT NULL DEFAULT 0,
  fetched_at      timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY (plant_id, market, delivery_date, block_no)
);

CREATE INDEX IF NOT EXISTS iex_dor_block_plant_date_idx ON iex_dor_block (plant_id, delivery_date);

ALTER TABLE iex_dor_block ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON iex_dor_block FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ergos_view_app') THEN
    GRANT SELECT ON iex_dor_block TO ergos_view_app;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON iex_dor_block FROM ergos_view_app;

    DROP POLICY IF EXISTS app_read ON iex_dor_block;
    CREATE POLICY app_read ON iex_dor_block FOR SELECT TO ergos_view_app
      USING (plant_id IN (SELECT app_accessible_plant_ids()));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON iex_dor_block FROM anon, authenticated;
  END IF;
END $$;

COMMIT;
