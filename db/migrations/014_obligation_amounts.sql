-- The amounts on each uploaded IEX Daily Obligation Report (iex_obligation_report), read from its PDF: the funds
-- pay-in for energy, each charge, IEX fees, GST and the report's Total, as costs in ₹ (the report prints pay-ins
-- as negatives; they are stored positive). Page 2's total traded MWh too.
-- Written by the upload route (admins, as themselves) and by web/scripts/obligation-amounts.ts (owner, for
-- reports uploaded before this table existed). Realised savings takes a day's IEX cost from here first.
--   read:   anyone who can see the plant
--   write:  admins only, for plants they can see
-- Not an ergOS table, so the sync never touches it. Safe to re-run.
SET client_min_messages = warning;
BEGIN;

CREATE TABLE IF NOT EXISTS iex_obligation_amount (
  report_id          bigint PRIMARY KEY REFERENCES iex_obligation_report (id) ON DELETE CASCADE,
  plant_id           integer NOT NULL,
  market             varchar(10) NOT NULL,
  delivery_date      date NOT NULL,
  energy_rs          numeric(14, 2) NOT NULL,   -- Funds Payin(-) / Payout(+), as a cost
  nldc_application_rs numeric(14, 2) NOT NULL,
  ctu_rs             numeric(14, 2) NOT NULL,
  nldc_scheduling_rs numeric(14, 2) NOT NULL,   -- buy + sell
  stu_rs             numeric(14, 2) NOT NULL,
  distribution_rs    numeric(14, 2) NOT NULL,
  other_rs           numeric(14, 2) NOT NULL,   -- Any other Charges
  sldc_rs            numeric(14, 2) NOT NULL,   -- SLDC + ALDC scheduling and operating
  fees_rs            numeric(14, 2) NOT NULL,   -- IEX fees
  gst_rs             numeric(14, 2) NOT NULL,   -- IGST + SGST + CGST + UTGST
  total_rs           numeric(14, 2) NOT NULL,   -- the report's Total
  traded_mwh         numeric(12, 4),            -- page 2: Total Trade (Buy + Sell) MWh
  read_at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS iex_obligation_amount_plant_date_idx ON iex_obligation_amount (plant_id, delivery_date);

REVOKE ALL ON iex_obligation_amount FROM PUBLIC;
ALTER TABLE iex_obligation_amount ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ergos_view_app') THEN
    GRANT SELECT, INSERT, UPDATE ON iex_obligation_amount TO ergos_view_app;
    REVOKE DELETE, TRUNCATE ON iex_obligation_amount FROM ergos_view_app;

    DROP POLICY IF EXISTS app_read ON iex_obligation_amount;
    CREATE POLICY app_read ON iex_obligation_amount FOR SELECT TO ergos_view_app
      USING (plant_id IN (SELECT app_accessible_plant_ids()));

    DROP POLICY IF EXISTS app_insert ON iex_obligation_amount;
    CREATE POLICY app_insert ON iex_obligation_amount FOR INSERT TO ergos_view_app
      WITH CHECK (app_is_admin() AND plant_id IN (SELECT app_accessible_plant_ids()));

    DROP POLICY IF EXISTS app_update ON iex_obligation_amount;
    CREATE POLICY app_update ON iex_obligation_amount FOR UPDATE TO ergos_view_app
      USING (app_is_admin())
      WITH CHECK (app_is_admin() AND plant_id IN (SELECT app_accessible_plant_ids()));
  END IF;
END $$;

COMMIT;
