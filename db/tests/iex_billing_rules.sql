-- IEX billing (migration 033): who may do what, and what the database refuses. Run as the database owner on a database with
-- the demo seed; everything happens in a transaction that is rolled back, so nothing is left behind:
--   psql "<owner url>" -f db/tests/iex_billing_rules.sql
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
-- runs the statements as one step, deferred checks included: 'ok', or the error (and then nothing of it is kept)
CREATE FUNCTION pg_temp.run(VARIADIC q text[]) RETURNS text LANGUAGE plpgsql AS $$
DECLARE s text;
BEGIN
  FOREACH s IN ARRAY q LOOP EXECUTE s; END LOOP;
  SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN RETURN SQLERRM;
END $$;
-- a statement for the demo plant K1 (900001), tagged by its docx_key so the checks can find it
CREATE FUNCTION pg_temp.st(tag text, f date, t date, days int, mwh numeric, amount numeric) RETURNS text LANGUAGE sql AS $$
  SELECT format($q$INSERT INTO iex_statement (plant_id, period_from, period_to, days, mwh, amount, docx_key, docx_sha256, docx_bytes, pdf_key, pdf_sha256, pdf_bytes, pdf_pages, created_by)
                  VALUES (900001, %L, %L, %s, %s, %s, %L, repeat('a', 64), 10, 'p', repeat('b', 64), 10, 2, 0)$q$, f, t, days, mwh, amount, tag)
$$;
CREATE FUNCTION pg_temp.day(tag text, market text, d date, mwh numeric, amount numeric) RETURNS text LANGUAGE sql AS $$
  SELECT format($q$INSERT INTO iex_statement_day (statement_id, plant_id, market, delivery_date, mwh, amount)
                  SELECT id, 900001, %L, %L, %s, %s FROM iex_statement WHERE docx_key = %L AND cancelled_at IS NULL$q$, market, d, mwh, amount, tag)
$$;
CREATE FUNCTION pg_temp.mail(tag text, to_addrs text, statement text DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT format($q$INSERT INTO iex_billing_email (plant_id, statement_id, to_addrs, greeting, subject, body_html, created_by)
                  VALUES (900001, (SELECT id FROM iex_statement WHERE docx_key = %L), %L::text[], 'Asha', %L, '<p>x</p>', 0)$q$, statement, to_addrs, tag)
$$;
CREATE FUNCTION pg_temp.w(kind text, d date, amount numeric, note text DEFAULT NULL, statement text DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT format($q$INSERT INTO iex_wallet_entry (plant_id, kind, entry_date, amount, note, statement_id, created_by)
                  VALUES (900001, %L, %L, %s, %L, (SELECT id FROM iex_statement WHERE docx_key = %L), 1)$q$, kind, d, amount, note, statement)
$$;

-- made-up IEX days for K1: two RTM days and a DAM day traded, a GDAM day with nothing
INSERT INTO iex_dor_day (plant_id, market, delivery_date, portfolio_id, total_rs, traded_mwh) VALUES
  (900001, 'RTM', '2020-01-01', 'TEST', 1000.50, 2), (900001, 'RTM', '2020-01-02', 'TEST', 2000.25, 4),
  (900001, 'DAM', '2020-01-02', 'TEST', 500.00, 1), (900001, 'GDAM', '2020-01-03', 'TEST', 0, 0);

SET ROLE ergos_view_app;

-- statements
SELECT set_config('app.user_id', '900002', false);   -- a manager who sees K1
SELECT pg_temp.chk(pg_temp.run(pg_temp.st('S1', '2020-01-01', '2020-01-01', 1, 2, 1000.50), pg_temp.day('S1', 'RTM', '2020-01-01', 2, 1000.50)) ~ 'row-level security',
  'manager: cannot make a statement');
SELECT set_config('app.user_id', '900001', false);   -- admin
SELECT pg_temp.chk(pg_temp.run(pg_temp.st('S1', '2020-01-01', '2020-01-02', 3, 7, 3500.75), pg_temp.day('S1', 'RTM', '2020-01-01', 2, 1000.50))
  ~ 'doesn''t add up', 'a statement whose days don''t add up to it is refused');
SELECT pg_temp.chk(pg_temp.run(pg_temp.st('S1', '2020-01-01', '2020-01-01', 1, 2, 1000), pg_temp.day('S1', 'RTM', '2020-01-01', 2, 1000))
  ~ 'in IEX''s report', 'a day at anything but IEX''s total is refused');
SELECT pg_temp.chk(pg_temp.run(pg_temp.st('S1', '2020-01-03', '2020-01-03', 1, 0, 0), pg_temp.day('S1', 'GDAM', '2020-01-03', 0, 0))
  ~ 'no IEX trade', 'a day with no trade is refused');
SELECT pg_temp.chk(pg_temp.run(pg_temp.st('S1', '2020-01-01', '2020-01-01', 2, 6, 3000.75), pg_temp.day('S1', 'RTM', '2020-01-01', 2, 1000.50),
  pg_temp.day('S1', 'RTM', '2020-01-02', 4, 2000.25)) ~ 'outside', 'a day outside the statement''s dates is refused');
SELECT pg_temp.chk(pg_temp.run(pg_temp.st('S1', '2020-01-01', iex_billing_today(), 1, 2, 1000.50)) ~ 'already traded', 'today and later can''t go on a statement');
SELECT pg_temp.chk(pg_temp.run(pg_temp.st('S1', '2020-01-01', '2020-01-02', 3, 7, 3500.75), pg_temp.day('S1', 'RTM', '2020-01-01', 2, 1000.50),
  pg_temp.day('S1', 'RTM', '2020-01-02', 4, 2000.25), pg_temp.day('S1', 'DAM', '2020-01-02', 1, 500)) = 'ok', 'admin: states three IEX days');
SELECT pg_temp.chk((SELECT created_by FROM iex_statement WHERE docx_key = 'S1') = 900001, 'the statement names who made it');
SELECT pg_temp.chk(pg_temp.run(pg_temp.st('S2', '2020-01-02', '2020-01-02', 1, 4, 2000.25), pg_temp.day('S2', 'RTM', '2020-01-02', 4, 2000.25))
  ~ 'iex_statement_day_once', 'a day already stated can''t be stated again');
SELECT pg_temp.chk(pg_temp.run($q$UPDATE iex_statement SET amount = 1 WHERE docx_key = 'S1'$q$) ~ 'permission denied', 'a statement can''t be edited');
SELECT pg_temp.chk(pg_temp.run($q$UPDATE iex_statement_day SET amount = 1$q$) ~ 'permission denied', 'its days can''t be edited');
SELECT pg_temp.chk(pg_temp.run($q$DELETE FROM iex_statement$q$) ~ 'permission denied', 'a statement can''t be deleted');

-- cancelling
SELECT set_config('app.user_id', '900002', false);
SELECT pg_temp.chk(pg_temp.run($q$UPDATE iex_statement SET cancelled_at = now(), cancelled_by = 1, cancel_reason = 'manager try' WHERE docx_key = 'S1'$q$) = 'ok'
  AND (SELECT cancelled_at FROM iex_statement WHERE docx_key = 'S1') IS NULL, 'manager: cannot cancel (the update touches nothing)');
SELECT set_config('app.user_id', '900001', false);
SELECT pg_temp.chk(pg_temp.run($q$UPDATE iex_statement SET cancelled_at = now(), cancelled_by = 1, cancel_reason = 'x' WHERE docx_key = 'S1'$q$) ~ 'say why', 'cancelling needs a reason');
SELECT set_config('t.r', pg_temp.run($q$UPDATE iex_statement SET cancelled_at = now(), cancelled_by = 1, cancel_reason = 'wrong dates' WHERE docx_key = 'S1'$q$), false);
SELECT pg_temp.chk(current_setting('t.r') = 'ok' AND (SELECT cancelled_by FROM iex_statement WHERE docx_key = 'S1') = 900001, 'admin: cancels, as themself');
SELECT pg_temp.chk((SELECT bool_and(NOT live) FROM iex_statement_day d JOIN iex_statement s ON s.id = d.statement_id WHERE s.docx_key = 'S1'), 'cancelling frees its days');
SELECT pg_temp.chk(pg_temp.run($q$UPDATE iex_statement SET cancel_reason = 'other reason' WHERE docx_key = 'S1'$q$) ~ 'already cancelled', 'a cancellation is final');
SELECT pg_temp.chk(pg_temp.run(pg_temp.st('S2', '2020-01-02', '2020-01-02', 1, 4, 2000.25), pg_temp.day('S2', 'RTM', '2020-01-02', 4, 2000.25)) = 'ok',
  'a freed day can be stated again');

-- emails
SELECT pg_temp.chk(pg_temp.run(pg_temp.mail('Statement', '{asha@example.com}', 'S2')) = 'ok', 'admin: records an email with its statement');
SELECT pg_temp.chk((SELECT created_by FROM iex_billing_email WHERE subject = 'Statement') = 900001, 'the email names who sent it');
SELECT pg_temp.chk(pg_temp.run(pg_temp.mail('Statement 2', '{asha@example.com}', 'S1')) ~ 'cancelled', 'no email for a cancelled statement');
SELECT pg_temp.chk(pg_temp.run(pg_temp.mail('Bad', '{not-an-address}')) ~ 'iex_billing_email_addrs', 'a bad address is refused');
SELECT pg_temp.chk(pg_temp.run(pg_temp.mail('Nobody', '{}')) ~ 'iex_billing_email_to', 'an email goes to someone');
SELECT pg_temp.chk(pg_temp.run($q$UPDATE iex_billing_email SET sent_at = now(), message_id = '<m@x>' WHERE subject = 'Statement'$q$) = 'ok', 'its result is filled in');
SELECT pg_temp.chk(pg_temp.run($q$UPDATE iex_billing_email SET error = 'again' WHERE subject = 'Statement'$q$) ~ 'never changes', 'and then never changes');
SELECT pg_temp.chk(pg_temp.run($q$UPDATE iex_billing_email SET body_html = 'y' WHERE subject = 'Statement'$q$) ~ 'permission denied', 'what it said can''t be edited');
SELECT pg_temp.chk(pg_temp.run($q$DELETE FROM iex_billing_email$q$) ~ 'permission denied', 'an email record can''t be deleted');
SELECT set_config('app.user_id', '900002', false);
SELECT pg_temp.chk(pg_temp.run(pg_temp.mail('Manager', '{asha@example.com}')) ~ 'row-level security', 'manager: cannot send');
SELECT set_config('app.user_id', '900001', false);

-- the wallet
SELECT pg_temp.chk(pg_temp.run(pg_temp.w('OPENING', '2020-01-01', 5000)) = 'ok', 'admin: sets an opening balance');
SELECT pg_temp.chk((SELECT created_by FROM iex_wallet_entry WHERE plant_id = 900001 AND kind = 'OPENING') = 900001, 'the entry names who added it');
SELECT pg_temp.chk(pg_temp.run(pg_temp.w('OPENING', '2020-01-02', 100)) ~ 'iex_wallet_one_opening', 'one opening balance at a time');
SELECT pg_temp.chk(pg_temp.run(pg_temp.w('RECEIPT', '2020-01-05', 0)) ~ 'iex_wallet_receipt', 'a receipt is above zero');
SELECT pg_temp.chk(pg_temp.run(pg_temp.w('ADJUSTMENT', '2020-01-05', -50)) ~ 'iex_wallet_adjustment', 'an adjustment says why');
SELECT pg_temp.chk(pg_temp.run(pg_temp.w('RECEIPT', iex_billing_today() + 1, 10)) ~ 'future', 'no entries dated in the future');
SELECT pg_temp.chk(pg_temp.run(pg_temp.w('OPENING', '2020-01-06', 10, NULL, 'S2')) ~ 'iex_wallet_statement', 'only a receipt is against a statement');
SELECT pg_temp.chk(pg_temp.run(pg_temp.w('RECEIPT', '2020-01-06', 2000.25, NULL, 'S2')) = 'ok', 'admin: records a receipt against a statement');
SELECT pg_temp.chk(pg_temp.run(pg_temp.w('ADJUSTMENT', '2020-01-06', -25.50, 'bank charges')) = 'ok', 'admin: adds an adjustment');
SELECT pg_temp.chk(pg_temp.run($q$UPDATE iex_wallet_entry SET amount = 1 WHERE plant_id = 900001$q$) ~ 'permission denied', 'an entry can''t be edited');
SELECT pg_temp.chk(pg_temp.run($q$DELETE FROM iex_wallet_entry WHERE plant_id = 900001$q$) ~ 'permission denied', 'an entry can''t be deleted');
SELECT pg_temp.chk(pg_temp.run($q$UPDATE iex_wallet_entry SET voided_at = now(), voided_by = 1, void_reason = 'x' WHERE plant_id = 900001 AND kind = 'ADJUSTMENT'$q$) ~ 'say why', 'voiding needs a reason');
SELECT set_config('t.r', pg_temp.run($q$UPDATE iex_wallet_entry SET voided_at = now(), voided_by = 1, void_reason = 'entered twice' WHERE plant_id = 900001 AND kind = 'ADJUSTMENT'$q$), false);
SELECT pg_temp.chk(current_setting('t.r') = 'ok' AND (SELECT voided_by FROM iex_wallet_entry WHERE plant_id = 900001 AND kind = 'ADJUSTMENT') = 900001, 'admin: voids, as themself');
SELECT pg_temp.chk(pg_temp.run($q$UPDATE iex_wallet_entry SET void_reason = 'again' WHERE plant_id = 900001 AND kind = 'ADJUSTMENT'$q$) ~ 'already voided', 'a void is final');
SELECT set_config('app.user_id', '900002', false);
SELECT pg_temp.chk((SELECT count(*) FROM iex_wallet_entry WHERE plant_id = 900001) = 3 AND (SELECT count(*) FROM iex_statement WHERE plant_id = 900001) = 2,
  'manager: sees the wallet and statements');
SELECT pg_temp.chk(pg_temp.run(pg_temp.w('RECEIPT', '2020-01-07', 10)) ~ 'row-level security', 'manager: cannot add to the wallet');

-- client users see nothing
SELECT set_config('app.user_id', '900003', false);
SELECT pg_temp.chk((SELECT count(*) FROM plant WHERE plant_id = 900001) = 1 AND (SELECT count(*) FROM iex_statement) + (SELECT count(*) FROM iex_statement_day)
  + (SELECT count(*) FROM iex_billing_email) + (SELECT count(*) FROM iex_wallet_entry) = 0, 'client user: sees their plant but no billing rows');

RESET ROLE;
\o
SELECT line FROM _r ORDER BY n;
SELECT count(*) FILTER (WHERE line LIKE 'ok:%') || ' ok, ' || count(*) FILTER (WHERE line LIKE 'FAIL:%') || ' failed' FROM _r;
ROLLBACK;
