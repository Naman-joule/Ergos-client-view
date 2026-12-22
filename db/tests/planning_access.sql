-- Planning tables (migration 026): only staff with manage_planning, and only for the plants they can see. Run as the database
-- owner on a database with the demo seed; everything happens in a transaction that is rolled back, so nothing is left behind:
--   psql "<owner url>" -f db/tests/planning_access.sql
-- Prints one line per check: "ok: ..." or "FAIL: ...".
\set QUIET on
\set ON_ERROR_STOP on
\pset tuples_only on
\pset format unaligned
\o /dev/null
BEGIN;
CREATE TEMP TABLE _r (n serial, line text);
GRANT INSERT ON _r TO ergos_view_app;
GRANT USAGE ON SEQUENCE _r_n_seq TO ergos_view_app;
CREATE FUNCTION pg_temp.chk(ok boolean, what text) RETURNS void LANGUAGE sql AS $$ INSERT INTO _r (line) VALUES (CASE WHEN ok THEN 'ok: ' ELSE 'FAIL: ' END || what) $$;
-- what a statement does for the current user: the rows it touched, or 'refused'
CREATE FUNCTION pg_temp.did(q text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE n bigint; BEGIN EXECUTE q; GET DIAGNOSTICS n = ROW_COUNT; RETURN n::text; EXCEPTION WHEN insufficient_privilege THEN RETURN 'refused'; END $$;

-- a manager for the cement client only, beside the demo's cement client user (900003); plant 900001 is cement, 900003 films
INSERT INTO "user" (id, email, name, password_hash, role_id, is_active) SELECT -1, 'staff-a@test.example', 'Staff A', 'x', id, true FROM role WHERE name = 'manager';
INSERT INTO user_client_map (id, user_id, client_id) VALUES (-1, -1, 900001);
INSERT INTO planning_limit (plant_id, noc_mw, updated_by) VALUES (900001, 2, -1), (900003, 2, 900002);
INSERT INTO planning_log (id, plant_id, by_id, by_name, action) VALUES (-1, 900001, -1, 'a', 'x'), (-2, 900003, 900002, 'b', 'x');
INSERT INTO planning_month (plant_id, month, updated_by) VALUES (900001, '2030-01-01', -1), (900003, '2030-01-01', 900002);
INSERT INTO planning_upload (id, plant_id, kind, filename, content, by_id, by_name) VALUES (-1, 900001, 'history', 'f', 'x', -1, 'a'), (-2, 900003, 'history', 'f', 'x', 900002, 'b');
INSERT INTO iex_price_forecast (id, date, block, market_type, predicted_mcp_rs_per_mwh) VALUES (-1, '2030-01-01', 1, 'DAM', 1);

SET ROLE ergos_view_app;
SELECT set_config('app.user_id', '', false);
SELECT pg_temp.chk((SELECT count(*) FROM planning_limit) + (SELECT count(*) FROM planning_month) + (SELECT count(*) FROM iex_price_forecast) = 0, 'no user: sees nothing');

SELECT set_config('app.user_id', '900003', false);
SELECT pg_temp.chk((SELECT count(*) FROM plant WHERE plant_id = 900001) = 1, 'client user: sees their own plant');
SELECT pg_temp.chk((SELECT count(*) FROM planning_limit) + (SELECT count(*) FROM planning_month) + (SELECT count(*) FROM planning_log) + (SELECT count(*) FROM planning_upload) = 0, 'client user: sees no planning rows of it');
SELECT pg_temp.chk((SELECT count(*) FROM iex_price_forecast) = 0, 'client user: sees no price forecast');
SELECT pg_temp.chk(pg_temp.did('INSERT INTO planning_season (plant_id, year, updated_by) VALUES (900001, 2030, 900003)') = 'refused', 'client user: cannot save');
SELECT pg_temp.chk(pg_temp.did('UPDATE planning_limit SET noc_mw = 9, updated_by = 900003') = '0', 'client user: cannot raise the NOC');

SELECT set_config('app.user_id', '-1', false);
SELECT pg_temp.chk((SELECT array_agg(plant_id) FROM planning_limit) = ARRAY[900001], 'staff: sees only their plants'' limits');
SELECT pg_temp.chk((SELECT array_agg(plant_id) FROM planning_month) = ARRAY[900001], 'staff: sees only their plants'' plans');
SELECT pg_temp.chk((SELECT count(*) FROM iex_price_forecast WHERE id = -1) = 1, 'staff: sees the price forecast');
SELECT pg_temp.chk(pg_temp.did('UPDATE planning_limit SET noc_mw = 1, updated_by = -1') = '1', 'staff: changes their own plant only');
SELECT pg_temp.chk(pg_temp.did('UPDATE planning_limit SET noc_mw = 1, updated_by = 900002') = 'refused', 'staff: cannot save in someone else''s name');
SELECT pg_temp.chk(pg_temp.did('UPDATE planning_month SET plant_id = 900003, updated_by = -1') = 'refused', 'staff: cannot move a plan to another plant');
SELECT pg_temp.chk(pg_temp.did('INSERT INTO planning_season (plant_id, year, updated_by) VALUES (900003, 2030, -1)') = 'refused', 'staff: cannot save for another client''s plant');
SELECT pg_temp.chk(pg_temp.did('INSERT INTO planning_log (plant_id, by_id, by_name, action) VALUES (900001, 900002, ''b'', ''x'')') = 'refused', 'staff: cannot log as someone else');
SELECT pg_temp.chk(pg_temp.did('INSERT INTO planning_log (plant_id, by_id, by_name, action) VALUES (900001, -1, ''a'', ''x'')') = '1', 'staff: can add to the log');
SELECT pg_temp.chk(pg_temp.did('UPDATE planning_log SET action = ''y''') = 'refused' AND pg_temp.did('DELETE FROM planning_log') = 'refused', 'staff: cannot change or remove the log');
SELECT pg_temp.chk(pg_temp.did('UPDATE planning_bid_issue SET format = ''csv''') = 'refused' AND pg_temp.did('DELETE FROM planning_bid_issue') = 'refused', 'staff: cannot change or remove issued bids');
SELECT pg_temp.chk(pg_temp.did('DELETE FROM planning_month') = 'refused' AND pg_temp.did('DELETE FROM planning_upload') = 'refused', 'staff: cannot delete plans or uploaded files');
SELECT pg_temp.chk(pg_temp.did('UPDATE iex_price_forecast SET predicted_mcp_rs_per_mwh = 0') = 'refused' AND pg_temp.did('UPDATE planning_grid_bill SET source = ''x''') = 'refused', 'staff: cannot change prices or grid bills');
RESET ROLE;
\o
SELECT line FROM _r ORDER BY n;
ROLLBACK;
