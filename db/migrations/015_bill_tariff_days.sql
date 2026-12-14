-- app_bill_tariff for many days in one call, without running it once per day.
--
-- app_bill_tariff (008) takes about 0.1 s a call, and the Billing and Energy pages price every day of a month
-- with it (30 calls, ~3.5 s). Its answer depends on the day only through
--   * the day's year and month, and
--   * whether the day falls inside each master row's effective window (effective_from::date <= day,
--     effective_to::date > day), in master_grid_discom_tariff and master_solar_tariff.
-- Both window tests flip only on an effective_from or effective_to date. So two days in the same month with
-- the same number of those dates on or before them get the same rows. This function groups the asked days
-- that way, calls app_bill_tariff once per group (on the group's first day) and returns each day with its group's
-- rows: exactly what calling app_bill_tariff for every day returns, usually with one or two calls a month.
--
-- The boundary dates are those of the plant's state (the rows app_bill_tariff reads); dates from rows it
-- ignores (superseded, other blocks) only split a group further, which is harmless. The ::date casts are the
-- same as app_bill_tariff's, in the same session, so both agree on the time zone.
--
-- RLS-safe: SECURITY DEFINER like app_bill_tariff, and returns nothing for plants the caller can't see
-- (app_bill_tariff itself checks again). The web app uses it when present and falls back to per-day calls.
-- Safe to re-run.

SET client_min_messages = warning;
BEGIN;

CREATE OR REPLACE FUNCTION app_bill_tariff_days(p_plant integer, p_days date[])
RETURNS TABLE (
  day          date,
  block        integer,
  tod          text,
  base_rate    float8,
  fppca_pct    float8,
  duty_pct     float8,
  grid_rate    float8,
  solar_rate   float8,
  source       text,
  src_year     integer,
  src_month    integer
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH st AS (
    SELECT lower(trim(pl.state)) AS state
    FROM plant pl
    WHERE pl.plant_id = p_plant AND pl.plant_id IN (SELECT app_accessible_plant_ids())
  ),
  -- every date on which one of the state's effective windows opens or closes (materialised: read once, not per day)
  edge AS MATERIALIZED (
    SELECT m.effective_from::date AS d FROM master_grid_discom_tariff m JOIN st ON lower(trim(m.state)) = st.state
     WHERE m.effective_from IS NOT NULL
    UNION
    SELECT m.effective_to::date FROM master_grid_discom_tariff m JOIN st ON lower(trim(m.state)) = st.state
     WHERE m.effective_to IS NOT NULL
    UNION
    SELECT s.effective_from::date FROM master_solar_tariff s JOIN st ON lower(trim(s.state)) = st.state
     WHERE s.effective_from IS NOT NULL
    UNION
    SELECT s.effective_to::date FROM master_solar_tariff s JOIN st ON lower(trim(s.state)) = st.state
     WHERE s.effective_to IS NOT NULL
  ),
  asked AS (
    SELECT DISTINCT k AS day FROM unnest(p_days) AS k WHERE k IS NOT NULL AND EXISTS (SELECT 1 FROM st)
  ),
  grp AS (
    SELECT a.day, date_trunc('month', a.day)::date AS mon, (SELECT count(*) FROM edge e WHERE e.d <= a.day) AS n
    FROM asked a
  ),
  rep AS (
    SELECT mon, n, min(day) AS day FROM grp GROUP BY mon, n
  ),
  priced AS MATERIALIZED (
    SELECT r.mon, r.n, t.*
    FROM rep r CROSS JOIN LATERAL app_bill_tariff(p_plant, r.day) t
  )
  SELECT g.day, p.block, p.tod, p.base_rate, p.fppca_pct, p.duty_pct, p.grid_rate, p.solar_rate, p.source, p.src_year, p.src_month
  FROM grp g JOIN priced p ON p.mon = g.mon AND p.n = g.n
  ORDER BY g.day, p.block
$$;

REVOKE ALL ON FUNCTION app_bill_tariff_days(integer, date[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_bill_tariff_days(integer, date[]) TO ergos_view_app;

COMMIT;
