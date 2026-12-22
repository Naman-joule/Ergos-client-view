-- NL-to-SQL ("Ask Ergos"): curated views for model-written SQL, a locked-down reader role,
-- and the service's own tables (conversations, memory, examples, cache). Idempotent.
-- Run as the database owner (superuser), e.g. on the server:
--   docker exec -i ergos-client-view-db sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "${POSTGRES_DB:-$POSTGRES_USER}"' < db/migrations/027_nl_query.sql
--
-- Security model (three layers; any one of them alone stops a cross-tenant read):
--   1. nl_service/validate.py only lets through one SELECT over allowed nl.* views.
--   2. Each query runs as ergos_nl_reader: SELECT on schema nl only, no access to public tables,
--      and (below) no EXECUTE on set_config(), so it cannot change app.user_id.
--   3. The nl views are owned by ergos_view_app and are NOT security_invoker, so Postgres applies
--      the existing RLS policies (written "TO ergos_view_app") to every read through them, keyed on
--      app.user_id exactly as for the web app. Tenant logic is not duplicated here.
--   app.nl_plant_ids only NARROWS results to the plants selected in the UI; it is a convenience
--   filter, not a security boundary (RLS already limits rows to the user's plants).
--
-- After running: set the service login's password by hand (never in git):
--   ALTER ROLE nl_service PASSWORD '<generated>';

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Roles
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ergos_nl_reader') THEN
    CREATE ROLE ergos_nl_reader NOLOGIN NOINHERIT NOBYPASSRLS;
  END IF;
  -- Login used by nl_service. No password here: it cannot log in until one is set by hand.
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nl_service') THEN
    CREATE ROLE nl_service LOGIN NOINHERIT NOBYPASSRLS CONNECTION LIMIT 10;
  END IF;
END $$;

-- nl_service runs each model query as SET LOCAL ROLE ergos_nl_reader.
GRANT ergos_nl_reader TO nl_service;

-- ---------------------------------------------------------------------------
-- 2. Nobody but the app roles may call set_config() (superusers are unaffected).
--    The web app (ergos_view_app) and the service set app.user_id with it; the reader must not.
--    Plain SET commands are not affected; only the SQL function is.
-- ---------------------------------------------------------------------------
REVOKE EXECUTE ON FUNCTION pg_catalog.set_config(text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pg_catalog.set_config(text, text, boolean) TO ergos_view_app, nl_service;

-- ---------------------------------------------------------------------------
-- 3. Curated views (schema nl). Keep in step with nl_service/catalog.yaml.
--    Meter timestamps follow the web app's METER_TS_CONVENTION through app.meter_shift
--    ('0 minutes' = timestamp marks the start of its 15-minute block, the default).
-- ---------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS nl;

CREATE OR REPLACE VIEW nl.v_plant AS
SELECT p.name                AS plant_name,
       c.name                AS client_name,
       p.state,
       p.discom,
       pt.type               AS plant_type,
       pt.sub_type           AS plant_sub_type,
       p.connected_load      AS connected_load_mw,
       p.voltage_level,
       p.is_active
FROM plant p
LEFT JOIN client c      ON c.client_id = p.client_id
LEFT JOIN plant_type pt ON pt.id = p.plant_type_id
WHERE nullif(current_setting('app.nl_plant_ids', true), '') IS NULL
   OR p.plant_id = ANY (nullif(current_setting('app.nl_plant_ids', true), '')::int[]);

-- LEFT JOIN plant: a consumer's mapped solar plant may belong to another client, so RLS hides its
-- plant row while its meter data stays visible (policy on plant_processed_meter_data).
CREATE OR REPLACE VIEW nl.v_meter_15min AS
SELECT coalesce(p.name, 'plant ' || m.plant_id)                              AS plant_name,
       s.t::date                                                              AS date,
       s.t                                                                    AS ts_ist,
       (extract(hour FROM s.t) * 4 + floor(extract(minute FROM s.t) / 15) + 1)::int AS block_no,
       m.kwh_delta                                                            AS kwh,
       m.cumulative_pf                                                        AS power_factor,
       lower(trim(m.flags))                                                   AS quality
FROM plant_processed_meter_data m
CROSS JOIN LATERAL (
  SELECT (m.meter_timestamp AT TIME ZONE 'Asia/Kolkata')
         - coalesce(nullif(current_setting('app.meter_shift', true), ''), '0 minutes')::interval AS t
) s
LEFT JOIN plant p ON p.plant_id = m.plant_id
WHERE nullif(current_setting('app.nl_plant_ids', true), '') IS NULL
   OR m.plant_id = ANY (nullif(current_setting('app.nl_plant_ids', true), '')::int[]);

CREATE OR REPLACE VIEW nl.v_meter_daily AS
SELECT plant_name,
       date,
       sum(kwh)                                          AS consumption_kwh,
       max(kwh) * 4                                      AS peak_kw,
       (count(*) FILTER (WHERE quality = 'missing'))::int AS missing_blocks
FROM nl.v_meter_15min
GROUP BY plant_name, date;

CREATE OR REPLACE VIEW nl.v_iex_blocks AS
SELECT coalesce(p.name, 'plant ' || b.plant_id) AS plant_name,
       b.date,
       mt.name                                  AS market,
       b.block_no,
       upper(b.type_)                           AS side,
       b.cleared_quantity_mw                    AS cleared_mw,
       b.cleared_quantity                       AS cleared_kwh,
       b.cleared_price,
       b.landed_cost                            AS landed_cost_rs,
       b.landed_cost_rs_per_kwh
FROM trading_result_block b
JOIN trading_result r       ON r.id = b.trading_result_id
LEFT JOIN market_types mt   ON mt.id = r.market_type_id
LEFT JOIN plant p           ON p.plant_id = b.plant_id
WHERE nullif(current_setting('app.nl_plant_ids', true), '') IS NULL
   OR b.plant_id = ANY (nullif(current_setting('app.nl_plant_ids', true), '')::int[]);

-- Owned by the RLS-bound app role (not the superuser, which would bypass RLS).
ALTER VIEW nl.v_plant       OWNER TO ergos_view_app;
ALTER VIEW nl.v_meter_15min OWNER TO ergos_view_app;
ALTER VIEW nl.v_meter_daily OWNER TO ergos_view_app;
ALTER VIEW nl.v_iex_blocks  OWNER TO ergos_view_app;
GRANT USAGE ON SCHEMA nl TO ergos_view_app;   -- v_meter_daily reads v_meter_15min as its owner

GRANT USAGE ON SCHEMA nl TO ergos_nl_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA nl TO ergos_nl_reader;

-- Postgres checks EXECUTE on functions inside RLS policies against the CURRENT role, not the view
-- owner, so the reader needs these. They only ever describe the user in app.user_id.
GRANT EXECUTE ON FUNCTION app_user_id(), app_is_admin(), app_accessible_plant_ids(),
  app_accessible_client_ids(), app_accessible_portfolio_ids() TO ergos_nl_reader;

-- ---------------------------------------------------------------------------
-- 4. Service tables (schema nl_app): never visible to the reader or the model.
--    The service filters every statement by user_id itself.
-- ---------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS nl_app;
CREATE EXTENSION IF NOT EXISTS pg_trgm SCHEMA nl_app;

CREATE TABLE IF NOT EXISTS nl_app.conversation (
  id               bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  user_id          integer NOT NULL,
  title            text,
  scope            jsonb,                 -- client / plants selected when it started
  rolling_summary  text,                  -- refreshed every few turns
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS nl_conversation_user_idx ON nl_app.conversation (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS nl_app.message (
  id               bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  conversation_id  bigint NOT NULL REFERENCES nl_app.conversation (id) ON DELETE CASCADE,
  user_id          integer NOT NULL,
  question         text NOT NULL,
  standalone_q     text,                  -- router's rewrite of a follow-up
  intent           text,                  -- data | follow_up | help | out_of_scope
  sql              text,                  -- validated SQL that ran
  chart            jsonb,
  assumptions      jsonb,
  row_count        integer,
  summary          text,
  error            text,
  usage            jsonb,                 -- per-call tokens incl. cache read/write
  latency_ms       integer,
  feedback         smallint CHECK (feedback IN (-1, 1)),
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS nl_message_conversation_idx ON nl_app.message (conversation_id, id);
CREATE INDEX IF NOT EXISTS nl_message_feedback_idx ON nl_app.message (created_at) WHERE feedback IS NOT NULL;

CREATE TABLE IF NOT EXISTS nl_app.user_memory (
  user_id     integer NOT NULL,
  key         text NOT NULL,
  value       text NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
);

CREATE TABLE IF NOT EXISTS nl_app.golden_query (
  id           bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  question     text NOT NULL,
  sql          text NOT NULL,
  views        text[] NOT NULL DEFAULT '{}',
  approved_by  integer,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS nl_golden_question_trgm_idx
  ON nl_app.golden_query USING gin (question nl_app.gin_trgm_ops);

CREATE TABLE IF NOT EXISTS nl_app.query_cache (
  key_hash    text PRIMARY KEY,           -- user + permissions + scope + question + catalogue version
  user_id     integer NOT NULL,
  sql         text NOT NULL,
  chart       jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS nl_query_cache_created_idx ON nl_app.query_cache (created_at);

GRANT USAGE ON SCHEMA nl_app TO nl_service;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA nl_app TO nl_service;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA nl_app TO nl_service;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA nl_app TO nl_service;   -- pg_trgm similarity()

-- ---------------------------------------------------------------------------
-- 5. Permission: admin-only while the feature is in testing.
--    Later rollout: add 'view_nl_query' for manager / client_user the same way.
-- ---------------------------------------------------------------------------
INSERT INTO permission (permission_name) VALUES ('view_nl_query')
ON CONFLICT (permission_name) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id)
SELECT r.id, p.permission_id FROM role r CROSS JOIN permission p
WHERE r.name = 'admin' AND p.permission_name = 'view_nl_query'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
