-- Ask Ergos: daily savings statements (ergOS's iex_tod_daily_obligation) as nl.v_daily_savings.
-- Run after 027 and 028. Idempotent.
--
-- One row per plant and trade day, the same statements the Savings page shows:
--  * a statement without plant_id belongs to the plant whose portfolio it is, when that portfolio
--    (from cleared trades or open access charges) is that plant's alone; same rule as the app's
--    STATEMENT_OF_PLANT (web/lib/queries/statement.ts). Plant names are not matched.
--  * several statements for one plant and day: the one with plant_id set wins, then the newest.
-- Owned by the RLS-bound app role like the other nl views, so a user sees only their statements.
--
--   docker exec -i ergos-client-view-db sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "${POSTGRES_DB:-$POSTGRES_USER}"' < db/migrations/029_nl_savings_view.sql

BEGIN;

DROP VIEW IF EXISTS nl.v_daily_savings;

CREATE VIEW nl.v_daily_savings AS
WITH portfolio_plant AS (
  SELECT u.portfolio_id, min(u.plant_id) AS plant_id
  FROM (
    SELECT b.portfolio_id, b.plant_id FROM trading_result_block b WHERE b.portfolio_id IS NOT NULL
    UNION
    SELECT c.portfolio_id, c.plant_id FROM plant_open_access_charges c
  ) u
  GROUP BY u.portfolio_id
  HAVING count(DISTINCT u.plant_id) = 1 AND bool_and(u.plant_id IS NOT NULL)
), s AS (
  SELECT DISTINCT ON (coalesce(o.plant_id, pp.plant_id), o.trade_date)
         coalesce(o.plant_id, pp.plant_id) AS resolved_plant_id,
         o.trade_date, o.volume_cleared_kwh, o.iex_energy_charge, o.iex_total_cost, o.avg_landed_iex_tariff,
         o.ctu_transmission_charges, o.stu_transmission_charges, o.distribution_charges, o.css,
         o.sldc_scheduling_charges, o.nldc_scheduling_buy, o.nldc_application_fees, o.fees, o.igst,
         o.grid_energy_cost, o.electricity_duty_amount, o.grid_total_cost, o.avg_grid_tariff,
         o.net_savings_per_day, o.percent_below_grid, o.is_locked
  FROM iex_tod_daily_obligation o
  LEFT JOIN portfolio_plant pp ON o.plant_id IS NULL AND pp.portfolio_id = o.portfolio_id
  WHERE coalesce(o.plant_id, pp.plant_id) IS NOT NULL
  ORDER BY coalesce(o.plant_id, pp.plant_id), o.trade_date, (o.plant_id IS NULL), o.id DESC
)
SELECT coalesce(p.name, 'plant ' || s.resolved_plant_id)  AS plant_name,
       c.name                                             AS client_name,
       s.trade_date                                       AS date,
       s.volume_cleared_kwh::numeric                      AS volume_kwh,
       s.iex_energy_charge::numeric                       AS iex_energy_rs,
       s.ctu_transmission_charges::numeric                AS ctu_transmission_rs,
       s.stu_transmission_charges::numeric                AS stu_transmission_rs,
       s.distribution_charges::numeric                    AS distribution_rs,
       s.css::numeric                                     AS cross_subsidy_surcharge_rs,
       s.sldc_scheduling_charges::numeric                 AS sldc_scheduling_rs,
       s.nldc_scheduling_buy::numeric                     AS nldc_scheduling_rs,
       s.nldc_application_fees::numeric                   AS nldc_application_rs,
       s.fees::numeric                                    AS exchange_fees_rs,
       s.igst::numeric                                    AS igst_rs,
       s.iex_total_cost::numeric                          AS iex_landed_cost_rs,
       s.avg_landed_iex_tariff::numeric                   AS iex_landed_rs_per_kwh,
       s.grid_energy_cost::numeric                        AS grid_energy_rs,
       s.electricity_duty_amount::numeric                 AS electricity_duty_rs,
       s.grid_total_cost::numeric                         AS grid_cost_rs,
       s.avg_grid_tariff::numeric                         AS grid_rs_per_kwh,
       s.net_savings_per_day::numeric                     AS savings_rs,
       s.percent_below_grid::numeric                      AS percent_below_grid,
       (coalesce(s.grid_total_cost, 0) = 0 AND coalesce(s.volume_cleared_kwh, 0) > 0) AS benchmark_missing,
       coalesce(s.is_locked, false)                       AS is_final
FROM s
LEFT JOIN plant p  ON p.plant_id = s.resolved_plant_id
LEFT JOIN client c ON c.client_id = p.client_id
WHERE nullif(current_setting('app.nl_plant_ids', true), '') IS NULL
   OR s.resolved_plant_id = ANY (nullif(current_setting('app.nl_plant_ids', true), '')::int[]);

ALTER VIEW nl.v_daily_savings OWNER TO ergos_view_app;
GRANT SELECT ON nl.v_daily_savings TO ergos_nl_reader;

COMMIT;
