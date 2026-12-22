"""Validator tests: no network, no database. Run from the repo root:
    python -m unittest discover -s nl_service/tests -t .
"""
import unittest

from nl_service.validate import ValidationError, validate

ALLOWED = frozenset({"nl.v_plant", "nl.v_meter_daily", "nl.v_iex_blocks"})
EXTRA = frozenset({"to_char", "nullif"})


def ok(sql, **kw):
    return validate(sql, ALLOWED, EXTRA, **kw)


class Accepts(unittest.TestCase):
    def test_simple_select_gets_limit(self):
        q = ok("SELECT plant_name FROM nl.v_plant")
        self.assertIn("LIMIT 5000", q.sql)
        self.assertEqual(q.views, {"nl.v_plant"})

    def test_aggregate_with_date_trunc_and_group_by(self):
        q = ok(
            "SELECT date_trunc('month', date) AS m, plant_name, sum(consumption_kwh) "
            "FROM nl.v_meter_daily WHERE date >= DATE '2026-01-01' GROUP BY 1, 2 ORDER BY 1"
        )
        self.assertIn("DATE_TRUNC", q.sql.upper())

    def test_cte_and_join(self):
        q = ok(
            "WITH d AS (SELECT plant_name, sum(consumption_kwh) kwh FROM nl.v_meter_daily GROUP BY 1) "
            "SELECT p.state, sum(d.kwh) FROM d JOIN nl.v_plant p USING (plant_name) GROUP BY 1"
        )
        self.assertEqual(q.views, {"nl.v_meter_daily", "nl.v_plant"})

    def test_lower_limit_is_kept_higher_is_capped(self):
        self.assertIn("LIMIT 10", ok("SELECT * FROM nl.v_plant LIMIT 10").sql)
        capped = ok("SELECT * FROM nl.v_plant LIMIT 999999").sql
        self.assertIn("LIMIT 5000", capped)
        self.assertNotIn("999999", capped)

    def test_union_is_wrapped_and_capped(self):
        q = ok("SELECT plant_name FROM nl.v_plant UNION SELECT plant_name FROM nl.v_iex_blocks")
        self.assertTrue(q.sql.upper().startswith("SELECT * FROM ("))
        self.assertIn("LIMIT 5000", q.sql)

    def test_extra_function_and_trailing_semicolon(self):
        ok("SELECT to_char(date, 'Mon YYYY') FROM nl.v_meter_daily;")

    def test_generate_series_in_from(self):
        ok("SELECT g FROM generate_series(1, 96) AS g")

    def test_table_names_are_case_insensitive(self):
        ok("SELECT * FROM NL.V_PLANT")

    def test_comments_are_dropped_from_output(self):
        q = ok("SELECT plant_name /* hi */ FROM nl.v_plant -- trailing")
        self.assertNotIn("hi", q.sql)
        self.assertNotIn("trailing", q.sql)


class Rejects(unittest.TestCase):
    def assertRejected(self, sql):
        with self.assertRaises(ValidationError, msg=sql):
            ok(sql)

    def test_scope_tampering(self):
        self.assertRejected("SELECT set_config('app.nl_plant_ids', '{1,2,3}', true)")
        self.assertRejected("SELECT pg_catalog.set_config('app.user_id', '1', true)")
        self.assertRejected("SELECT current_setting('app.user_id')")
        self.assertRejected("SET ROLE postgres")
        self.assertRejected("RESET ROLE")

    def test_set_config_hidden_in_a_valid_query(self):
        self.assertRejected(
            "SELECT plant_name FROM nl.v_plant WHERE set_config('app.nl_plant_ids','{1}',true) IS NOT NULL"
        )

    def test_writes_and_ddl(self):
        for sql in (
            "INSERT INTO nl.v_plant VALUES (1)",
            "UPDATE nl.v_plant SET plant_name = 'x'",
            "DELETE FROM nl.v_plant",
            "DROP TABLE plant",
            "CREATE TABLE x (a int)",
            "TRUNCATE plant",
            "COPY plant TO '/tmp/x'",
            "SELECT * INTO stolen FROM nl.v_plant",
            "WITH d AS (DELETE FROM plant RETURNING *) SELECT * FROM d",
        ):
            self.assertRejected(sql)

    def test_multiple_statements(self):
        self.assertRejected("SELECT 1; DROP TABLE plant")
        self.assertRejected("SELECT * FROM nl.v_plant; SELECT * FROM nl.v_plant")

    def test_raw_tables_and_catalogs(self):
        for sql in (
            "SELECT * FROM plant",
            "SELECT * FROM public.plant",
            'SELECT * FROM "user"',
            "SELECT * FROM pg_catalog.pg_roles",
            "SELECT * FROM information_schema.tables",
            "SELECT * FROM nl.v_bills",             # exists in nl, but not allowed for this user
            "SELECT * FROM db.nl.v_plant",
            "SELECT * FROM nl.v_plant JOIN plant USING (plant_name)",
        ):
            self.assertRejected(sql)

    def test_unknown_or_dangerous_functions(self):
        for sql in (
            "SELECT pg_sleep(100)",
            "SELECT pg_read_file('/etc/passwd')",
            "SELECT dblink('host=evil', 'select 1')",
            "SELECT lo_import('/etc/passwd')",
            "SELECT query_to_xml('select * from plant', true, true, '')",
            "SELECT my_custom_fn(1) FROM nl.v_plant",
            "SELECT nl.some_func() FROM nl.v_plant",
        ):
            self.assertRejected(sql)

    def test_reg_casts(self):
        self.assertRejected("SELECT 'plant'::regclass")

    def test_locking(self):
        self.assertRejected("SELECT * FROM nl.v_plant FOR UPDATE")
        self.assertRejected("SELECT * FROM nl.v_plant FOR SHARE")

    def test_empty_and_garbage(self):
        self.assertRejected("")
        self.assertRejected("   ;  ")
        self.assertRejected("this is not sql at all )(")


class FetchFirst(unittest.TestCase):
    def test_small_fetch_keeps_its_count(self):
        q = ok("SELECT * FROM nl.v_plant FETCH FIRST 10 ROWS ONLY")
        self.assertTrue(q.sql.endswith("LIMIT 10"), q.sql)

    def test_large_fetch_is_capped(self):
        q = ok("SELECT * FROM nl.v_plant FETCH FIRST 99999 ROWS ONLY")
        self.assertTrue(q.sql.endswith("LIMIT 5000"), q.sql)

    def test_non_literal_limit_is_capped(self):
        q = ok("SELECT * FROM nl.v_plant LIMIT (SELECT 999999)")
        self.assertTrue(q.sql.endswith("LIMIT 5000"), q.sql)


if __name__ == "__main__":
    unittest.main()
