-- CTU (inter-state, ISTS) transmission loss, as Grid-India's NLDC publishes it each week at
-- https://grid-india.in/en/markets/transmission-losses ("Applicable Transmission Loss"): the all-India loss %
-- for each week, Monday to Sunday, under the CERC Sharing Regulations 2020 (from 2 Nov 2020; earlier notices give
-- regional slab rates, not one figure, and are not stored). Loaded by sync/ctu_losses.py (owner, so RLS doesn't
-- apply to it), which a cron job runs every few hours; a revised notice updates its week's loss_pct.
-- Public data: every signed-in user may read it. Safe to re-run.
SET client_min_messages = warning;
BEGIN;

CREATE TABLE IF NOT EXISTS ctu_transmission_loss (
  from_date  date          NOT NULL,
  to_date    date          NOT NULL,
  loss_pct   numeric(5, 2) NOT NULL,
  PRIMARY KEY (from_date, to_date),
  CHECK (to_date >= from_date),
  CHECK (loss_pct >= 0 AND loss_pct < 100)
);

REVOKE ALL ON ctu_transmission_loss FROM PUBLIC;
ALTER TABLE ctu_transmission_loss ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ergos_view_app') THEN
    GRANT SELECT ON ctu_transmission_loss TO ergos_view_app;
    DROP POLICY IF EXISTS app_read ON ctu_transmission_loss;
    CREATE POLICY app_read ON ctu_transmission_loss FOR SELECT TO ergos_view_app USING (app_user_id() IS NOT NULL);
  END IF;
END $$;

COMMIT;
