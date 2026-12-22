-- NL-to-SQL Phase 0: what does the reporting DB on the Linux server actually have?
-- READ-ONLY. Changes nothing. Run as the database owner (or a superuser):
--   psql "$TARGET_DATABASE_URL" -f db/checks/nl_phase0.sql > nl_phase0.out
-- Send nl_phase0.out back; it decides how migration 027 scopes the nl views.
\pset pager off
BEGIN READ ONLY;

\echo '== 1. Server, current role, extensions'
SELECT version();
SELECT current_user, rolsuper AS is_superuser FROM pg_roles WHERE rolname = current_user;
SELECT extname, extversion FROM pg_extension ORDER BY 1;                 -- want pg_trgm for example lookup
SELECT name FROM pg_available_extensions WHERE name = 'pg_trgm';

\echo '== 2. App roles (from 002_security.sql) and who can log in'
SELECT rolname, rolcanlogin, rolbypassrls, rolsuper
FROM pg_roles WHERE rolname NOT LIKE 'pg\_%' ORDER BY 1;

\echo '== 3. Tables expected from db/migrations 001-025: missing ones are listed'
SELECT t AS missing_table FROM unnest(ARRAY[
  'client','plant_type','plant','role','permission','role_permission','user','user_client_map',
  'user_plant_map','markets','market_types','plant_gen_con_mapping','plant_open_access_charges',
  'state_grid_discom_tariff','state_grid_solar_tariff','plant_processed_meter_data','trading_result',
  'trading_result_block','prebid_plan','banking','iex_tod_daily_obligation','optimization_results',
  'dashboard_config','sync_runs','master_grid_discom_tariff','master_solar_tariff',
  'day_ahead_market_snapshot','real_time_market_snapshot','green_day_ahead_market_snapshot',
  'iex_obligation_report','login_failure','upsldc_energy_account','iex_obligation_amount',
  'electricity_bill','ctu_transmission_loss','maintenance_log','electricity_bill_reading',
  'electricity_bill_reading_tod','processed_forecast_data','electricity_bill_page',
  'plant_market_mapping','iex_dor_day','iex_dor_block'
]) AS t
WHERE to_regclass(format('public.%I', t)) IS NULL;

\echo '== 4. Tables in public that are NOT in the migrations (extra / renamed)'
SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND c.relname NOT IN (
  'client','plant_type','plant','role','permission','role_permission','user','user_client_map',
  'user_plant_map','markets','market_types','plant_gen_con_mapping','plant_open_access_charges',
  'state_grid_discom_tariff','state_grid_solar_tariff','plant_processed_meter_data','trading_result',
  'trading_result_block','prebid_plan','banking','iex_tod_daily_obligation','optimization_results',
  'dashboard_config','sync_runs','master_grid_discom_tariff','master_solar_tariff',
  'day_ahead_market_snapshot','real_time_market_snapshot','green_day_ahead_market_snapshot',
  'iex_obligation_report','login_failure','upsldc_energy_account','iex_obligation_amount',
  'electricity_bill','ctu_transmission_loss','maintenance_log','electricity_bill_reading',
  'electricity_bill_reading_tod','processed_forecast_data','electricity_bill_page',
  'plant_market_mapping','iex_dor_day','iex_dor_block')
ORDER BY 1;

\echo '== 5. Row-level security: enabled / forced per table'
SELECT c.relname, c.relrowsecurity AS rls_enabled, c.relforcerowsecurity AS rls_forced
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind IN ('r','p') ORDER BY 1;

\echo '== 6. Policies (which role they apply to, and the filter)'
SELECT tablename, policyname, cmd, roles, qual FROM pg_policies WHERE schemaname = 'public' ORDER BY 1, 2;

\echo '== 7. RLS helper functions (app_*)'
SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args, p.prosecdef AS security_definer
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.proname LIKE 'app\_%' ORDER BY 1;

\echo '== 8. Who may EXECUTE set_config (we plan to revoke it from PUBLIC)'
SELECT proacl FROM pg_proc WHERE proname = 'set_config' AND pronamespace = 'pg_catalog'::regnamespace;

\echo '== 9. Grants to the app role on public tables'
SELECT grantee, privilege_type, count(*) AS tables
FROM information_schema.role_table_grants
WHERE table_schema = 'public' AND grantee NOT IN ('postgres', 'PUBLIC')
GROUP BY 1, 2 ORDER BY 1, 2;

\echo '== 10. RBAC seed and rough data volumes'
SELECT r.name AS role, string_agg(p.permission_name, ', ' ORDER BY p.permission_name) AS permissions
FROM role r LEFT JOIN role_permission rp ON rp.role_id = r.id
LEFT JOIN permission p ON p.permission_id = rp.permission_id GROUP BY 1 ORDER BY 1;
SELECT relname, n_live_tup AS approx_rows FROM pg_stat_user_tables
WHERE schemaname = 'public' ORDER BY n_live_tup DESC LIMIT 15;

\echo '== 11. Does schema nl exist yet?'
SELECT nspname FROM pg_namespace WHERE nspname = 'nl';

ROLLBACK;
