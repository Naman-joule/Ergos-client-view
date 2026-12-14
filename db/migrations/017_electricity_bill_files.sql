-- Electricity bills: a bill month can hold several files (the bill, a bundle, an annexure…), numbered 1, 2, … in
-- upload order. Replaces the one-file-per-month rule of 016. Existing rows become file 1 of their month.
-- Safe to re-run.

SET client_min_messages = warning;
BEGIN;

ALTER TABLE electricity_bill ADD COLUMN IF NOT EXISTS seq smallint NOT NULL DEFAULT 1;
DO $$ BEGIN
  ALTER TABLE electricity_bill ADD CONSTRAINT electricity_bill_seq_check CHECK (seq >= 1);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
ALTER TABLE electricity_bill DROP CONSTRAINT IF EXISTS electricity_bill_plant_id_bill_month_key;
CREATE UNIQUE INDEX IF NOT EXISTS electricity_bill_plant_month_seq_key ON electricity_bill (plant_id, bill_month, seq);
CREATE UNIQUE INDEX IF NOT EXISTS electricity_bill_file_path_key ON electricity_bill (file_path);

COMMIT;
