-- Ask Ergos: keep a snapshot of each answer's result (columns + up to 1000 rows) with the message, so a
-- conversation reopened later shows its chart and table as they were when the summary was written.
-- Run after 027. Idempotent. The service works without it (it then re-runs the saved SQL instead).
--   docker exec -i ergos-client-view-db sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "${POSTGRES_DB:-$POSTGRES_USER}"' < db/migrations/030_nl_message_result.sql

ALTER TABLE nl_app.message ADD COLUMN IF NOT EXISTS result jsonb;   -- {"columns": [...], "rows": [[...]], "truncated": bool}
