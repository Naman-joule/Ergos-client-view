-- Ask Ergos: solar, electricity bills and ToD tariff views, plus more plant details in nl.v_plant.
-- Run after 027, 028 and 029. Idempotent.
--
--   nl.v_solar_15min / nl.v_solar_daily   solar allocated to each consumer plant, the Energy page's way:
--       each active plant_gen_con_mapping's generator meter kWh x s_t_ratio, and per block
--       solar used = min(solar, demand - IEX), surplus = solar - used (lib/supply.ts allocate: IEX first, then solar)
--   nl.v_solar_mapping / nl.v_solar_generation_daily   which solar plant feeds which consumer, at what
--       s_t_ratio, and each solar plant's own generation before the share
--   nl.v_electricity_bill / _tod          the DISCOM bills as read by sync/bill_reader.py (migration 020)
--   nl.v_tod_tariff                       the DISCOM ToD tariff per plant, month and block (app_tod_schedule, 005/006)
--
-- Like the other nl views: owned by ergos_view_app so RLS applies, filtered by app.nl_plant_ids.
--   docker exec -i ergos-client-view-db sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "${POSTGRES_DB:-$POSTGRES_USER}"' < db/migrations/031_nl_solar_bills_tod.sql

BEGIN;

DROP VIEW IF EXISTS nl.v_solar_daily;
DROP VIEW IF EXISTS nl.v_solar_generation_daily;
DROP VIEW IF EXISTS nl.v_solar_mapping;
DROP VIEW IF EXISTS nl.v_solar_15min;
DROP VIEW IF EXISTS nl.v_electricity_bill_tod;
DROP VIEW IF EXISTS nl.v_electricity_bill;
DROP VIEW IF EXISTS nl.v_tod_tariff;

-- ---------------------------------------------------------------- plant details (columns added at the end)
CREATE OR REPLACE VIEW nl.v_plant AS
SELECT p.name                           AS plant_name,
       c.name                           AS client_name,
       p.state,
       p.discom,
       pt.type                          AS plant_type,
       pt.sub_type                      AS plant_sub_type,
       p.connected_load::numeric        AS connected_load_mw,
       p.voltage_level,
       p.is_active,
       p.category_name                  AS tariff_category,
       p.category_code                  AS tariff_category_code,
       p.iex_contract_limit_kwh::numeric AS iex_contract_limit_kwh,
       coalesce(p.is_auto_trading_enabled, false) AS auto_trading_enabled,
       (SELECT count(*) FROM plant_gen_con_mapping g WHERE g.target_plant_id = p.plant_id AND g.is_active)::int
                                        AS mapped_solar_plants
FROM plant p
LEFT JOIN client c      ON c.client_id = p.client_id
LEFT JOIN plant_type pt ON pt.id = p.plant_type_id
WHERE nullif(current_setting('app.nl_plant_ids', true), '') IS NULL
   OR p.plant_id = ANY (nullif(current_setting('app.nl_plant_ids', true), '')::int[]);

-- ---------------------------------------------------------------- solar
CREATE VIEW nl.v_solar_15min AS
WITH shift AS (
  SELECT coalesce(nullif(current_setting('app.meter_shift', true), ''), '0 minutes')::interval AS s
),
solar AS (            -- allocated solar per consumer plant and block
  SELECT g.target_plant_id AS plant_id,
         (m.meter_timestamp AT TIME ZONE 'Asia/Kolkata') - shift.s AS t,
         sum(m.kwh_delta * g.s_t_ratio) AS kwh
  FROM plant_gen_con_mapping g
  JOIN plant_processed_meter_data m ON m.plant_id = g.source_plant_id
  CROSS JOIN shift
  WHERE g.is_active
  GROUP BY 1, 2
),
demand AS (
  SELECT m.plant_id, (m.meter_timestamp AT TIME ZONE 'Asia/Kolkata') - shift.s AS t, sum(m.kwh_delta) AS kwh
  FROM plant_processed_meter_data m CROSS JOIN shift
  WHERE m.plant_id IN (SELECT target_plant_id FROM plant_gen_con_mapping WHERE is_active)
  GROUP BY 1, 2
),
iex AS (
  SELECT b.plant_id, b.date, b.block_no, sum(coalesce(b.cleared_quantity, b.cleared_quantity_mw * 250)) AS kwh
  FROM trading_result_block b
  WHERE upper(b.type_) = 'BUY'
    AND b.plant_id IN (SELECT target_plant_id FROM plant_gen_con_mapping WHERE is_active)
  GROUP BY 1, 2, 3
),
blocks AS (
  SELECT s.plant_id, s.t, s.t::date AS d,
         (extract(hour FROM s.t) * 4 + floor(extract(minute FROM s.t) / 15) + 1)::int AS block_no,
         s.kwh AS solar, d.kwh AS demand
  FROM solar s
  LEFT JOIN demand d ON d.plant_id = s.plant_id AND d.t = s.t
)
SELECT coalesce(p.name, 'plant ' || x.plant_id)                   AS plant_name,
       x.d                                                        AS date,
       x.t                                                        AS ts_ist,
       x.block_no,
       x.solar::numeric                                           AS solar_kwh,
       x.demand::numeric                                          AS demand_kwh,
       coalesce(i.kwh, 0)::numeric                                AS iex_kwh,
       least(x.solar, greatest(coalesce(x.demand, 0) - coalesce(i.kwh, 0), 0))::numeric AS solar_used_kwh,
       (x.solar - least(x.solar, greatest(coalesce(x.demand, 0) - coalesce(i.kwh, 0), 0)))::numeric AS solar_surplus_kwh
FROM blocks x
LEFT JOIN iex i  ON i.plant_id = x.plant_id AND i.date = x.d AND i.block_no = x.block_no
LEFT JOIN plant p ON p.plant_id = x.plant_id
WHERE nullif(current_setting('app.nl_plant_ids', true), '') IS NULL
   OR x.plant_id = ANY (nullif(current_setting('app.nl_plant_ids', true), '')::int[]);

-- Which solar (generation) plant feeds which consumer plant, at what share, and how much the solar plant
-- generated in total each day (before the share). A consumer's solar = generation x s_t_ratio, summed over its
-- solar plants. A solar plant of another client shows as 'solar plant <id>' (its plant row is not visible).
CREATE VIEW nl.v_solar_mapping AS
SELECT coalesce(c.name, 'plant ' || g.target_plant_id)        AS plant_name,
       coalesce(s.name, 'solar plant ' || g.source_plant_id)  AS solar_plant_name,
       g.s_t_ratio::numeric                                   AS share_ratio,
       g.source_capacity::numeric                             AS solar_capacity,
       g.target_capacity::numeric                             AS consumer_capacity,
       coalesce(g.is_banking_enabled, false)                  AS banking_enabled,
       coalesce(g.is_active, false)                           AS is_active
FROM plant_gen_con_mapping g
LEFT JOIN plant c ON c.plant_id = g.target_plant_id
LEFT JOIN plant s ON s.plant_id = g.source_plant_id
WHERE nullif(current_setting('app.nl_plant_ids', true), '') IS NULL
   OR g.target_plant_id = ANY (nullif(current_setting('app.nl_plant_ids', true), '')::int[]);

CREATE VIEW nl.v_solar_generation_daily AS
SELECT coalesce(c.name, 'plant ' || g.target_plant_id)        AS plant_name,
       coalesce(s.name, 'solar plant ' || g.source_plant_id)  AS solar_plant_name,
       ((m.meter_timestamp AT TIME ZONE 'Asia/Kolkata')
         - coalesce(nullif(current_setting('app.meter_shift', true), ''), '0 minutes')::interval)::date AS date,
       sum(m.kwh_delta)::numeric                              AS generation_kwh,
       g.s_t_ratio::numeric                                   AS share_ratio,
       sum(m.kwh_delta * g.s_t_ratio)::numeric                AS allocated_kwh
FROM plant_gen_con_mapping g
JOIN plant_processed_meter_data m ON m.plant_id = g.source_plant_id
LEFT JOIN plant c ON c.plant_id = g.target_plant_id
LEFT JOIN plant s ON s.plant_id = g.source_plant_id
WHERE g.is_active
  AND (nullif(current_setting('app.nl_plant_ids', true), '') IS NULL
       OR g.target_plant_id = ANY (nullif(current_setting('app.nl_plant_ids', true), '')::int[]))
GROUP BY 1, 2, 3, g.s_t_ratio;

CREATE VIEW nl.v_solar_daily AS
SELECT plant_name,
       date,
       sum(solar_kwh)         AS solar_kwh,
       sum(solar_used_kwh)    AS solar_used_kwh,
       sum(solar_surplus_kwh) AS solar_surplus_kwh,
       sum(demand_kwh)        AS demand_kwh,
       max(solar_kwh) * 4     AS peak_solar_kw
FROM nl.v_solar_15min
GROUP BY plant_name, date;

-- ---------------------------------------------------------------- electricity bills (DISCOM), as read from the bill files
CREATE VIEW nl.v_electricity_bill AS
SELECT coalesce(p.name, 'plant ' || r.plant_id)  AS plant_name,
       r.consumption_month                       AS month,
       r.oa_month,
       r.kind                                    AS bill_kind,
       r.status                                  AS reading_status,
       r.bill_no,
       r.bill_date,
       r.line_loss_pct, r.power_factor, r.fppa_pct, r.ed_pct, r.rebate_pct,
       r.billable_demand_kva, r.fixed_rate_per_kva,
       r.energy_rs, r.fixed_rs, r.minimum_rs, r.excess_demand_rs, r.low_pf_rs, r.ed_rs, r.lpsc_rs,
       r.current_bill_rs, r.fppa_rs, r.arrear_rs, r.rebate_rs, r.net_payable_rs,
       (SELECT sum(t.billable_kvah) FROM electricity_bill_reading_tod t
         WHERE t.plant_id = r.plant_id AND t.consumption_month = r.consumption_month) AS billable_kvah
FROM electricity_bill_reading r
LEFT JOIN plant p ON p.plant_id = r.plant_id
WHERE nullif(current_setting('app.nl_plant_ids', true), '') IS NULL
   OR r.plant_id = ANY (nullif(current_setting('app.nl_plant_ids', true), '')::int[]);

CREATE VIEW nl.v_electricity_bill_tod AS
SELECT coalesce(p.name, 'plant ' || t.plant_id)  AS plant_name,
       t.consumption_month                       AS month,
       t.tod                                     AS tod_slot,
       t.hours,
       t.consumption_kvah, t.prev_kvah, t.oa_periphery_kwh, t.available_kwh, t.available_kvah,
       t.extra_prev_kvah, t.adjusted_kvah, t.billable_kvah, t.slab_pct, t.rate AS rate_rs_per_kvah, t.amount_rs
FROM electricity_bill_reading_tod t
LEFT JOIN plant p ON p.plant_id = t.plant_id
WHERE nullif(current_setting('app.nl_plant_ids', true), '') IS NULL
   OR t.plant_id = ANY (nullif(current_setting('app.nl_plant_ids', true), '')::int[]);

-- ---------------------------------------------------------------- ToD tariff
-- One row per plant, month and block from 2024 to next month. Filter by plant and month: each (plant, month)
-- runs app_tod_schedule once. That function only answers for plants the user can see.
CREATE VIEW nl.v_tod_tariff AS
SELECT p.name                                     AS plant_name,
       mo.m::date                                 AS month,
       t.block                                    AS block_no,
       to_char(time '00:00' + (t.block - 1) * interval '15 minutes', 'HH24:MI') AS block_start,
       upper(regexp_replace(t.tod, '[^A-Za-z]', '', 'g')) AS tod_slot,
       t.grid_rate::numeric                       AS grid_rs_per_kwh,
       t.solar_rate::numeric                      AS solar_rs_per_kwh,
       make_date(t.src_year, t.src_month, 1)      AS tariff_month,
       t.source                                   AS tariff_source
FROM plant p
CROSS JOIN generate_series(date '2024-01-01', date_trunc('month', now()) + interval '1 month', interval '1 month') AS mo(m)
CROSS JOIN LATERAL app_tod_schedule(p.plant_id, mo.m::date) t
WHERE nullif(current_setting('app.nl_plant_ids', true), '') IS NULL
   OR p.plant_id = ANY (nullif(current_setting('app.nl_plant_ids', true), '')::int[]);

-- ---------------------------------------------------------------- owner, grants
ALTER VIEW nl.v_solar_15min          OWNER TO ergos_view_app;
ALTER VIEW nl.v_solar_daily          OWNER TO ergos_view_app;
ALTER VIEW nl.v_solar_mapping        OWNER TO ergos_view_app;
ALTER VIEW nl.v_solar_generation_daily OWNER TO ergos_view_app;
ALTER VIEW nl.v_electricity_bill     OWNER TO ergos_view_app;
ALTER VIEW nl.v_electricity_bill_tod OWNER TO ergos_view_app;
ALTER VIEW nl.v_tod_tariff           OWNER TO ergos_view_app;
GRANT SELECT ON ALL TABLES IN SCHEMA nl TO ergos_nl_reader;
-- A function called inside a view is checked against the querying role. The validator never lets model SQL
-- call it directly, and it returns nothing for plants the user can't see.
GRANT EXECUTE ON FUNCTION app_tod_schedule(integer, date) TO ergos_nl_reader;

COMMIT;
