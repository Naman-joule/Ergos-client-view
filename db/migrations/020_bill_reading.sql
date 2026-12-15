-- The figures on each DISCOM bill, read by sync/bill_reader.py (Claude reads the uploaded bill files: PDFs and scans).
-- One reading per plant and consumption month (electricity_bill.bill_month), all of that month's files read together.
--
--   electricity_bill_reading      the bill's header, charges and totals
--   electricity_bill_reading_tod  its consumption table, one row per ToD slot (TOD-1 … TOD-4)
--
-- The PVVNL "Open Access Adjustment Bill" for consumption month M+1 adjusts the open-access units bought in month M
-- (OA units at periphery = UPSLDC's total share × (1 − STU loss)) against the month's consumption, slot by slot.
-- `kind` is 'other' for anything else (a regular site bill, an older layout): its slot table stays empty.
-- `status`: 'read' (every arithmetic check passed), 'needs_review' (one failed: see `checks`), 'corrected' (an admin
-- edited the figures in the app; the reader leaves it alone unless run with --force).
-- The app reads a plant's readings; admins may correct them. Only the owner (the reader) inserts.
-- Safe to re-run.

SET client_min_messages = warning;
BEGIN;

CREATE TABLE IF NOT EXISTS electricity_bill_reading (
  plant_id             integer NOT NULL,             -- no FK: the sync may rewrite plant rows
  consumption_month    date NOT NULL CHECK (extract(day FROM consumption_month) = 1),
  oa_month             date CHECK (extract(day FROM oa_month) = 1),
  kind                 varchar(20) NOT NULL CHECK (kind IN ('oa_adjustment', 'other')),
  status               varchar(20) NOT NULL CHECK (status IN ('read', 'needs_review', 'corrected')),
  bill_no              varchar(40),
  bill_date            date,
  -- header
  line_loss_pct        numeric(6, 3),                -- e.g. 3.000
  power_factor         numeric(6, 4),                -- e.g. 0.9980
  fppa_pct             numeric(7, 3),                -- e.g. -7.930
  ed_pct               numeric(6, 3),                -- e.g. 7.500
  rebate_pct           numeric(6, 3),                -- due-date rebate, e.g. 1.000
  billable_demand_kva  numeric(12, 2),
  fixed_rate_per_kva   numeric(10, 2),
  -- charges, ₹
  energy_rs            numeric(14, 2),
  fixed_rs             numeric(14, 2),
  minimum_rs           numeric(14, 2),
  excess_demand_rs     numeric(14, 2),
  low_pf_rs            numeric(14, 2),
  ed_rs                numeric(14, 2),
  lpsc_rs              numeric(14, 2),               -- late payment surcharge
  current_bill_rs      numeric(14, 2),
  fppa_rs              numeric(14, 2),
  arrear_rs            numeric(14, 2),
  rebate_rs            numeric(14, 2),
  net_payable_rs       numeric(14, 2),
  -- how it was read
  checks               jsonb NOT NULL DEFAULT '[]',  -- [{name, ok, detail}]
  raw                  jsonb,                        -- the full extraction, as returned
  model                varchar(60),
  source_bill_ids      bigint[] NOT NULL DEFAULT '{}',
  source_uploaded_at   timestamptz,                  -- latest upload among the files read
  read_at              timestamptz NOT NULL DEFAULT now(),
  corrected_by         integer,
  corrected_at         timestamptz,
  PRIMARY KEY (plant_id, consumption_month)
);

CREATE TABLE IF NOT EXISTS electricity_bill_reading_tod (
  plant_id             integer NOT NULL,
  consumption_month    date NOT NULL,
  tod                  smallint NOT NULL CHECK (tod BETWEEN 1 AND 8),
  hours                varchar(20),                  -- "05 to 11"
  prev_kvah            numeric(14, 3),               -- consumption in the OA month
  consumption_kvah     numeric(14, 3),               -- consumption in the consumption month
  oa_periphery_kwh     numeric(14, 3),               -- OA units at periphery (OA month), kWh purchased
  available_kwh        numeric(14, 3),               -- after line loss
  available_kvah       numeric(14, 3),               -- ÷ power factor
  extra_prev_kvah      numeric(14, 3),               -- surplus OA carried in from the month before
  adjusted_kvah        numeric(14, 3),               -- final adjustable units
  billable_kvah        numeric(14, 3),               -- billable consumption at the distribution licensee
  slab_pct             numeric(6, 2),                -- ToD rebate (−) / surcharge (+), %
  rate                 numeric(10, 4),               -- ₹/kVAh
  amount_rs            numeric(14, 2),
  PRIMARY KEY (plant_id, consumption_month, tod),
  FOREIGN KEY (plant_id, consumption_month) REFERENCES electricity_bill_reading ON DELETE CASCADE
);

ALTER TABLE electricity_bill_reading ENABLE ROW LEVEL SECURITY;
ALTER TABLE electricity_bill_reading_tod ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON electricity_bill_reading, electricity_bill_reading_tod FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ergos_view_app') THEN
    GRANT SELECT, UPDATE ON electricity_bill_reading, electricity_bill_reading_tod TO ergos_view_app;
    REVOKE INSERT, DELETE, TRUNCATE ON electricity_bill_reading, electricity_bill_reading_tod FROM ergos_view_app;

    DROP POLICY IF EXISTS app_read ON electricity_bill_reading;
    CREATE POLICY app_read ON electricity_bill_reading FOR SELECT TO ergos_view_app
      USING (plant_id IN (SELECT app_accessible_plant_ids()));
    DROP POLICY IF EXISTS app_update ON electricity_bill_reading;
    CREATE POLICY app_update ON electricity_bill_reading FOR UPDATE TO ergos_view_app
      USING (app_is_admin() AND plant_id IN (SELECT app_accessible_plant_ids()))
      WITH CHECK (app_is_admin() AND plant_id IN (SELECT app_accessible_plant_ids()));

    DROP POLICY IF EXISTS app_read ON electricity_bill_reading_tod;
    CREATE POLICY app_read ON electricity_bill_reading_tod FOR SELECT TO ergos_view_app
      USING (plant_id IN (SELECT app_accessible_plant_ids()));
    DROP POLICY IF EXISTS app_update ON electricity_bill_reading_tod;
    CREATE POLICY app_update ON electricity_bill_reading_tod FOR UPDATE TO ergos_view_app
      USING (app_is_admin() AND plant_id IN (SELECT app_accessible_plant_ids()))
      WITH CHECK (app_is_admin() AND plant_id IN (SELECT app_accessible_plant_ids()));
  END IF;
END $$;

COMMIT;
