-- NL views return numeric instead of double precision. Idempotent; run after 026.
-- Why: model SQL rounds with round(x, 2), which Postgres only defines for numeric. On double
-- precision columns it failed ("function round(double precision, integer) does not exist") and
-- cost every such question a repair round-trip. The catalogue already documents these as numeric.
--
-- Same definitions, filters, owner and grants as 026; only the measure columns are cast.
-- A view's column types cannot be changed with CREATE OR REPLACE, so the views are dropped and
-- recreated inside one transaction (readers see either the old or the new views, never neither).
-- Note: after this, re-running 026 on its own fails at its view step; run 027 after it again.
--   docker exec -i ergos-client-view-db sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "${POSTGRES_DB:-$POSTGRES_USER}"' < db/migrations/028_nl_numeric_views.sql

BEGIN;

DROP VIEW IF EXISTS nl.v_meter_daily;
DROP VIEW IF EXISTS nl.v_meter_15min;
DROP VIEW IF EXISTS nl.v_iex_blocks;
DROP VIEW IF EXISTS nl.v_plant;

CREATE VIEW nl.v_plant AS
SELECT p.name                           AS plant_name,
       c.name                           AS client_name,
       p.state,
       p.discom,
       pt.type                          AS plant_type,
       pt.sub_type                      AS plant_sub_type,
       p.connected_load::numeric        AS connected_load_mw,
       p.voltage_level,
       p.is_active
FROM plant p
LEFT JOIN client c      ON c.client_id = p.client_id
LEFT JOIN plant_type pt ON pt.id = p.plant_type_id
WHERE nullif(current_setting('app.nl_plant_ids', true), '') IS NULL
   OR p.plant_id = ANY (nullif(current_setting('app.nl_plant_ids', true), '')::int[]);

-- LEFT JOIN plant: a consumer's mapped solar plant may belong to another client, so RLS hides its
-- plant row while its meter data stays visible (policy on plant_processed_meter_data).
CREATE VIEW nl.v_meter_15min AS
SELECT coalesce(p.name, 'plant ' || m.plant_id)                              AS plant_name,
       s.t::date                                                              AS date,
       s.t                                                                    AS ts_ist,
       (extract(hour FROM s.t) * 4 + floor(extract(minute FROM s.t) / 15) + 1)::int AS block_no,
       m.kwh_delta::numeric                                                   AS kwh,
       m.cumulative_pf::numeric                                               AS power_factor,
       lower(trim(m.flags))                                                   AS quality
FROM plant_processed_meter_data m
CROSS JOIN LATERAL (
  SELECT (m.meter_timestamp AT TIME ZONE 'Asia/Kolkata')
         - coalesce(nullif(current_setting('app.meter_shift', true), ''), '0 minutes')::interval AS t
) s
LEFT JOIN plant p ON p.plant_id = m.plant_id
WHERE nullif(current_setting('app.nl_plant_ids', true), '') IS NULL
   OR m.plant_id = ANY (nullif(current_setting('app.nl_plant_ids', true), '')::int[]);

CREATE VIEW nl.v_meter_daily AS
SELECT plant_name,
       date,
       sum(kwh)                                          AS consumption_kwh,
       max(kwh) * 4                                      AS peak_kw,
       (count(*) FILTER (WHERE quality = 'missing'))::int AS missing_blocks
FROM nl.v_meter_15min
GROUP BY plant_name, date;

CREATE VIEW nl.v_iex_blocks AS
SELECT coalesce(p.name, 'plant ' || b.plant_id) AS plant_name,
       b.date,
       mt.name                                  AS market,
       b.block_no,
       upper(b.type_)                           AS side,
       b.cleared_quantity_mw::numeric           AS cleared_mw,
       b.cleared_quantity::numeric              AS cleared_kwh,
       b.cleared_price::numeric                 AS cleared_price,
       b.landed_cost::numeric                   AS landed_cost_rs,
       b.landed_cost_rs_per_kwh::numeric        AS landed_cost_rs_per_kwh
FROM trading_result_block b
JOIN trading_result r       ON r.id = b.trading_result_id
LEFT JOIN market_types mt   ON mt.id = r.market_type_id
LEFT JOIN plant p           ON p.plant_id = b.plant_id
WHERE nullif(current_setting('app.nl_plant_ids', true), '') IS NULL
   OR b.plant_id = ANY (nullif(current_setting('app.nl_plant_ids', true), '')::int[]);

-- Owned by the RLS-bound app role so the existing RLS policies apply (see 026).
ALTER VIEW nl.v_plant       OWNER TO ergos_view_app;
ALTER VIEW nl.v_meter_15min OWNER TO ergos_view_app;
ALTER VIEW nl.v_meter_daily OWNER TO ergos_view_app;
ALTER VIEW nl.v_iex_blocks  OWNER TO ergos_view_app;
GRANT SELECT ON ALL TABLES IN SCHEMA nl TO ergos_nl_reader;

COMMIT;
