-- NL-to-SQL isolation checks for migration 027. Safe on the live database: everything runs in
-- one transaction that is rolled back. Run as the database owner (superuser), e.g.:
--   docker exec -i ergos-client-view-db sh -c 'psql -U "$POSTGRES_USER" -d "${POSTGRES_DB:-$POSTGRES_USER}"' < db/tests/nl_isolation.sql
-- Prints one line per check: "ok: ..." or "FAIL: ...". Any FAIL blocks the rollout.
--
-- Instead of fixed demo ids it checks every active user: what the reader sees through the nl views
-- must equal (plants) or be contained in (meter, IEX) what the existing RLS gives ergos_view_app.
\set QUIET on
\pset tuples_only on
\pset format unaligned
\pset pager off
BEGIN;

\o /dev/null
CREATE TEMP TABLE _check (n serial, line text);
CREATE FUNCTION pg_temp.chk(ok boolean, what text, detail text DEFAULT '') RETURNS void
LANGUAGE sql AS $$ INSERT INTO _check (line) VALUES (CASE WHEN ok THEN 'ok: ' || what ELSE 'FAIL: ' || what || ' ' || coalesce(detail, '') END) $$;
-- Results are always recorded as the superuser, after switching back from the role under test.

-- ---------------------------------------------------------------- privileges
SELECT pg_temp.chk(EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ergos_nl_reader')
                   AND EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'nl'), 'migration 027 is applied');
SELECT pg_temp.chk(NOT rolcanlogin AND NOT rolbypassrls AND NOT rolsuper, 'reader cannot log in or bypass RLS')
FROM pg_roles WHERE rolname = 'ergos_nl_reader';
SELECT pg_temp.chk(NOT has_function_privilege('ergos_nl_reader', 'pg_catalog.set_config(text,text,boolean)', 'EXECUTE'),
                   'reader cannot call set_config()');
SELECT pg_temp.chk(has_function_privilege('ergos_view_app', 'pg_catalog.set_config(text,text,boolean)', 'EXECUTE'),
                   'web app role can still call set_config()');
SELECT pg_temp.chk(has_function_privilege('nl_service', 'pg_catalog.set_config(text,text,boolean)', 'EXECUTE'),
                   'service role can call set_config()');
SELECT pg_temp.chk(count(*) = 0, 'reader has SELECT on no public table', string_agg(c.relname, ','))
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm')
  AND has_table_privilege('ergos_nl_reader', c.oid, 'SELECT');
SELECT pg_temp.chk(count(*) = 0, 'reader has no access to nl_app', string_agg(c.relname, ','))
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'nl_app' AND c.relkind IN ('r', 'p', 'v', 'm')
  AND has_table_privilege('ergos_nl_reader', c.oid, 'SELECT');
SELECT pg_temp.chk(count(*) = 0, 'every nl view is owned by ergos_view_app (so RLS applies)', string_agg(viewname || '=' || viewowner, ','))
FROM pg_views WHERE schemaname = 'nl' AND viewowner <> 'ergos_view_app';

-- ---------------------------------------------------------------- reader cannot escape
-- Each attempt runs as the reader inside its own sub-block; the outcome is recorded after RESET ROLE.
DO $$
DECLARE
  attempt record;
  refused boolean;
  n_plant bigint; any_meter boolean; any_iex boolean;
BEGIN
  PERFORM set_config('app.user_id', '', true);
  PERFORM set_config('app.nl_plant_ids', '', true);
  FOR attempt IN SELECT * FROM (VALUES
      ('reader: set_config(app.user_id) is refused', $q$SELECT set_config('app.user_id', '1', true)$q$),
      ('reader: set_config(role) is refused',        $q$SELECT set_config('role', 'ergos_view_app', true)$q$),
      ('reader: raw table public.plant is refused',  $q$SELECT 1 FROM public.plant LIMIT 1$q$),
      ('reader: "user" table is refused',            $q$SELECT 1 FROM public."user" LIMIT 1$q$),
      ('reader: nl_app.message is refused',          $q$SELECT 1 FROM nl_app.message LIMIT 1$q$),
      ('reader: cannot write through a view',        $q$DELETE FROM nl.v_plant$q$)
    ) AS t(what, sql)
  LOOP
    EXECUTE 'SET LOCAL ROLE ergos_nl_reader';
    BEGIN
      EXECUTE attempt.sql;
      refused := false;
    EXCEPTION WHEN insufficient_privilege OR object_not_in_prerequisite_state OR feature_not_supported THEN
      refused := true;
    END;
    EXECUTE 'RESET ROLE';
    PERFORM pg_temp.chk(refused, attempt.what, 'it succeeded');
  END LOOP;

  -- No user set: the views must be empty (RLS sees no user).
  EXECUTE 'SET LOCAL ROLE ergos_nl_reader';
  SELECT count(*) INTO n_plant FROM nl.v_plant;
  SELECT EXISTS (SELECT 1 FROM nl.v_meter_15min) INTO any_meter;
  SELECT EXISTS (SELECT 1 FROM nl.v_iex_blocks) INTO any_iex;
  EXECUTE 'RESET ROLE';
  PERFORM pg_temp.chk(n_plant = 0, 'no user: nl.v_plant is empty', n_plant::text);
  PERFORM pg_temp.chk(NOT any_meter, 'no user: nl.v_meter_15min is empty');
  PERFORM pg_temp.chk(NOT any_iex, 'no user: nl.v_iex_blocks is empty');
END $$;

-- ---------------------------------------------------------------- per user: views == RLS
DO $$
DECLARE
  u record;
  rls_plants text[]; rls_meter text[]; rls_iex text[];
  nl_plants text[];  nl_meter text[];  nl_iex text[];
  users_checked int := 0; first_plant int; narrowed bigint;
  vname text; nl_other text[];
BEGIN
  FOR u IN SELECT id, email FROM "user" WHERE is_active ORDER BY id LOOP
    PERFORM set_config('app.user_id', u.id::text, true);
    PERFORM set_config('app.nl_plant_ids', '', true);

    -- What the web app (ergos_view_app under RLS) sees, as plant names.
    EXECUTE 'SET LOCAL ROLE ergos_view_app';
    SELECT coalesce(array_agg(name ORDER BY name), '{}') INTO rls_plants FROM plant;
    SELECT coalesce(array_agg(DISTINCT coalesce(p.name, 'plant ' || m.plant_id)), '{}') INTO rls_meter
      FROM (SELECT DISTINCT plant_id FROM plant_processed_meter_data) m LEFT JOIN plant p USING (plant_id);
    SELECT coalesce(array_agg(DISTINCT coalesce(p.name, 'plant ' || b.plant_id)), '{}') INTO rls_iex
      FROM (SELECT DISTINCT plant_id FROM trading_result_block) b LEFT JOIN plant p USING (plant_id);
    SELECT min(plant_id) INTO first_plant FROM plant;
    EXECUTE 'RESET ROLE';

    -- What the model's queries see.
    EXECUTE 'SET LOCAL ROLE ergos_nl_reader';
    SELECT coalesce(array_agg(plant_name ORDER BY plant_name), '{}') INTO nl_plants FROM nl.v_plant;
    SELECT coalesce(array_agg(DISTINCT plant_name), '{}') INTO nl_meter FROM nl.v_meter_15min;
    SELECT coalesce(array_agg(DISTINCT plant_name), '{}') INTO nl_iex FROM nl.v_iex_blocks;
    EXECUTE 'RESET ROLE';

    PERFORM pg_temp.chk(nl_plants = rls_plants, format('user %s: nl.v_plant matches RLS (%s plants)', u.id, cardinality(rls_plants)),
                        format('nl=%s rls=%s', nl_plants, rls_plants));
    PERFORM pg_temp.chk(nl_meter <@ rls_meter AND rls_meter <@ nl_meter, format('user %s: meter plants match RLS', u.id),
                        format('nl=%s rls=%s', nl_meter, rls_meter));
    PERFORM pg_temp.chk(nl_iex <@ rls_iex AND rls_iex <@ nl_iex, format('user %s: IEX plants match RLS', u.id),
                        format('nl=%s rls=%s', nl_iex, rls_iex));

    -- Views keyed to the user's own (consumer) plants: every plant they name must be one the user can see.
    FOREACH vname IN ARRAY ARRAY['v_daily_savings', 'v_solar_mapping', 'v_solar_generation_daily', 'v_solar_daily',
                                 'v_electricity_bill', 'v_electricity_bill_tod', 'v_tod_tariff', 'v_material_production'] LOOP
      CONTINUE WHEN to_regclass('nl.' || vname) IS NULL;          -- its migration isn't applied here yet
      EXECUTE 'SET LOCAL ROLE ergos_nl_reader';
      IF vname = 'v_tod_tariff' THEN       -- one month is enough, and keeps the check fast
        EXECUTE format('SELECT coalesce(array_agg(DISTINCT plant_name), ''{}'') FROM nl.%I WHERE month = date_trunc(''month'', now())::date', vname) INTO nl_other;
      ELSE
        EXECUTE format('SELECT coalesce(array_agg(DISTINCT plant_name), ''{}'') FROM nl.%I', vname) INTO nl_other;
      END IF;
      EXECUTE 'RESET ROLE';
      PERFORM pg_temp.chk(nl_other <@ rls_plants, format('user %s: nl.%s shows only their plants (%s)', u.id, vname, cardinality(nl_other)),
                          format('outside access: %s', (SELECT array_agg(x) FROM unnest(nl_other) x WHERE NOT x = ANY (rls_plants))));
    END LOOP;

    -- Narrowing to one selected plant returns just that plant.
    IF first_plant IS NOT NULL THEN
      PERFORM set_config('app.nl_plant_ids', format('{%s}', first_plant), true);
      EXECUTE 'SET LOCAL ROLE ergos_nl_reader';
      SELECT count(*) INTO narrowed FROM nl.v_plant;
      EXECUTE 'RESET ROLE';
      PERFORM pg_temp.chk(narrowed = 1, format('user %s: UI scope narrows to one plant', u.id), narrowed::text);
      -- Narrowing to a plant outside the user's access must not widen anything.
      PERFORM set_config('app.nl_plant_ids', '{-1}', true);
      EXECUTE 'SET LOCAL ROLE ergos_nl_reader';
      SELECT count(*) INTO narrowed FROM nl.v_plant;
      EXECUTE 'RESET ROLE';
      PERFORM pg_temp.chk(narrowed = 0, format('user %s: scope outside access returns nothing', u.id), narrowed::text);
    END IF;
    users_checked := users_checked + 1;
  END LOOP;
  PERFORM pg_temp.chk(users_checked > 0, format('checked %s active users', users_checked));
END $$;

\o
SELECT line FROM _check ORDER BY n;
ROLLBACK;
