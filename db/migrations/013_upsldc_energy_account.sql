-- UPSLDC monthly open-access energy account, page 4 ("TOD wise Open Access Transactions"): per plant, month and
-- ToD time period, the drawee's share of inter-state (A) and intra-state (B) power, their total (C = A + B) and
-- the total after transmission losses. Loaded from the PDFs UPSLDC publishes at
-- https://nrt.upsldc.org/eass/portal/mis/GeneratorMEAReport.jsp by sync/upsldc_energy_account.py (owner, so RLS
-- doesn't apply to it). Not an ergOS table, so the 15-minute sync never touches it.
-- The app may read a plant's rows only when the user can see that plant, like every plant table.
-- Safe to re-run.
SET client_min_messages = warning;
BEGIN;

CREATE TABLE IF NOT EXISTS upsldc_energy_account (
  id                            bigserial PRIMARY KEY,
  plant_id                      integer NOT NULL REFERENCES plant (plant_id),
  upsldc_gen_id                 integer NOT NULL,          -- UPSLDC generator id (genID), e.g. 945
  year                          integer NOT NULL,
  month                         integer NOT NULL CHECK (month BETWEEN 1 AND 12),
  row_no                        integer NOT NULL,          -- order on page 4
  time_period                   text    NOT NULL,          -- as printed, e.g. '5 hrs to 11 hrs'
  inter_state_schedule_mwh      numeric,                   -- (A) inter-state schedule at CTU-STU periphery, all sources
  intra_state_share_mwh         numeric,                   -- (B) share of drawee from actual gross injection of intra-state generation
  total_share_mwh               numeric,                   -- (C = A + B) total share of drawee
  total_share_after_losses_mwh  numeric,                   -- total share of drawee after accounting for transmission losses
  report_version                integer,
  source_pdf                    text,                      -- portal path of the PDF it was read from
  loaded_at                     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (plant_id, year, month, row_no)
);

REVOKE ALL ON upsldc_energy_account FROM PUBLIC;
ALTER TABLE upsldc_energy_account ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ergos_view_app') THEN
    GRANT SELECT ON upsldc_energy_account TO ergos_view_app;
    DROP POLICY IF EXISTS app_read ON upsldc_energy_account;
    CREATE POLICY app_read ON upsldc_energy_account FOR SELECT TO ergos_view_app
      USING (plant_id IN (SELECT app_accessible_plant_ids()));
  END IF;
END $$;

COMMIT;
