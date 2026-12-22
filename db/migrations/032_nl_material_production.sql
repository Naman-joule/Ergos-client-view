-- Ask Ergos: material (product) production per plant as nl.v_material_production.
-- Reads public.meterial_production, meterial and meterial_plant_mapping (spelt "meterial" in the database;
-- created on the server outside this repo's migrations, each with RLS policies for ergos_view_app).
-- Run after 027. Idempotent.
--
-- Granularity differs by plant: some plants report one monthly total dated the 1st (e.g. Haldiram A65), others
-- report daily. `granularity` says which, so a question about one day is not answered from a monthly total.
-- Negative quantities are kept as stored (reversals / returns): sums are net production.
--
--   docker exec -i ergos-client-view-db sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "${POSTGRES_DB:-$POSTGRES_USER}"' < db/migrations/032_nl_material_production.sql

BEGIN;

DROP VIEW IF EXISTS nl.v_material_production;

CREATE VIEW nl.v_material_production AS
-- A row is a monthly total when it is dated the 1st and the plant reported nothing else that month. Checked with
-- an index probe on (plant_id, date) per 1st-of-month row; a per-month aggregate joined back here was planned as a
-- re-run per row under RLS and did not finish (seen on the server, 38K rows).
SELECT coalesce(p.name, 'plant ' || mp.plant_id)               AS plant_name,
       mp.date,
       CASE WHEN extract(day FROM mp.date) = 1
             AND NOT EXISTS (SELECT 1 FROM meterial_production x
                             WHERE x.plant_id = mp.plant_id AND x.date > mp.date
                               AND x.date < (mp.date + interval '1 month')::date)
            THEN 'month' ELSE 'day' END                       AS granularity,
       mp.meterial_id                                         AS material_id,
       m.meterial_description                                 AS material_description,
       m.meterial_family                                      AS material_family,
       mp.default_uom                                         AS uom,
       mp.uom_no                                              AS quantity,
       mp.default_unom_kg                                     AS kg_per_unit,
       mp.total_kg
FROM meterial_production mp
LEFT JOIN meterial m ON m.meterial_id = mp.meterial_id
LEFT JOIN plant p    ON p.plant_id = mp.plant_id
WHERE nullif(current_setting('app.nl_plant_ids', true), '') IS NULL
   OR mp.plant_id = ANY (nullif(current_setting('app.nl_plant_ids', true), '')::int[]);

ALTER VIEW nl.v_material_production OWNER TO ergos_view_app;
GRANT SELECT ON nl.v_material_production TO ergos_nl_reader;

COMMIT;
