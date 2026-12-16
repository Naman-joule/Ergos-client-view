-- Bill pages: each page of an uploaded bill, rendered as a JPEG by the bill reader (sync/bill_reader.py), so the app can
-- show the bill as issued beside the figures read from it, with the printed line of each charge marked on the page.
-- The line for each charge (its page, its text and where it sits) is in electricity_bill_reading.raw->'placements'.
-- Written by the reader only; the app reads it under the same plant rules as electricity_bill. Safe to re-run.

SET client_min_messages = warning;
BEGIN;

CREATE TABLE IF NOT EXISTS electricity_bill_page (
  bill_id     integer NOT NULL REFERENCES electricity_bill (id) ON DELETE CASCADE,
  plant_id    integer NOT NULL,                       -- copied from the bill, so the row policy needs no join
  page        smallint NOT NULL CHECK (page >= 1),    -- 1-based, within the file
  width       integer NOT NULL CHECK (width > 0),     -- pixels of the JPEG
  height      integer NOT NULL CHECK (height > 0),
  jpeg        bytea NOT NULL,
  rendered_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bill_id, page)
);

ALTER TABLE electricity_bill_page ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON electricity_bill_page FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ergos_view_app') THEN
    GRANT SELECT ON electricity_bill_page TO ergos_view_app;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON electricity_bill_page FROM ergos_view_app;

    DROP POLICY IF EXISTS app_read ON electricity_bill_page;
    CREATE POLICY app_read ON electricity_bill_page FOR SELECT TO ergos_view_app
      USING (plant_id IN (SELECT app_accessible_plant_ids()));
  END IF;
END $$;

COMMIT;
