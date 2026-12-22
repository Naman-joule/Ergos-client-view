"""TOON encoder and catalogue tests: no network, no database."""
import datetime as dt
import unittest
from decimal import Decimal
from pathlib import Path

from nl_service import catalog, toon
from nl_service.validate import validate

CATALOG = catalog.load(Path(__file__).resolve().parents[1] / "catalog.yaml")


class Toon(unittest.TestCase):
    def test_uniform_rows_become_a_table(self):
        out = toon.encode({"plants": [{"name": "A", "mw": 5}, {"name": "B", "mw": 2.5}]})
        self.assertEqual(out, "plants[2]{name,mw}:\n  A,5\n  B,2.5")

    def test_scalars(self):
        row = {
            "d": dt.date(2026, 12, 1),
            "ts": dt.datetime(2026, 12, 1, 9, 15),
            "n": None,
            "b": True,
            "f": 1.23456789,
            "whole": 3.0,
            "neg_zero": -0.0,
            "dec": Decimal("12.50"),
        }
        out = toon.table("r", [row])
        self.assertEqual(out.splitlines()[1], '  2026-12-01,"2026-12-01T09:15",null,true,1.234568,3,0,12.5')

    def test_strings_that_need_quotes(self):
        out = toon.encode({"x": ["a,b", "true", "42", "", " pad", "-x", "plain text"]})
        self.assertEqual(out, 'x[7]: "a,b","true","42",""," pad","-x",plain text')

    def test_nested_and_mixed(self):
        out = toon.encode({"turn": {"q": "kwh by month", "cols": ["month", "kwh"]}})
        self.assertEqual(out, "turn:\n  q: kwh by month\n  cols[2]: month,kwh")

    def test_empty_table_keeps_columns(self):
        self.assertEqual(toon.table("rows", [], ["a", "b"]), "rows[0]{a,b}:")

    def test_toon_is_smaller_than_json(self):
        import json

        rows = [{"plant_name": f"Plant {i}", "date": f"2026-11-{i:02d}", "consumption_kwh": 1000.5 + i} for i in range(1, 29)]
        self.assertLess(len(toon.table("rows", rows)), 0.6 * len(json.dumps(rows)))


class Catalog(unittest.TestCase):
    def test_permissions_filter_views(self):
        client_basic = CATALOG.allowed_view_names(set())
        self.assertEqual(client_basic, {"nl.v_plant"})
        with_iex = CATALOG.allowed_view_names({"view_iex"})
        self.assertIn("nl.v_iex_blocks", with_iex)
        self.assertNotIn("nl.v_meter_daily", with_iex)

    def test_schema_cards_are_stable_and_filtered(self):
        a = CATALOG.schema_cards({"view_iex", "view_today"})
        b = CATALOG.schema_cards({"view_today", "view_iex"})
        self.assertEqual(a, b)  # byte-identical -> prompt cache hits
        self.assertIn("nl.v_iex_blocks[10]{col,type,desc}:", a)
        self.assertNotIn("v_iex_blocks", CATALOG.schema_cards({"view_today"}))

    def test_validator_uses_catalogue_permissions(self):
        allowed = CATALOG.allowed_view_names({"view_today"})
        validate("SELECT * FROM nl.v_meter_daily", allowed, CATALOG.extra_functions)
        with self.assertRaises(ValueError):
            validate("SELECT * FROM nl.v_iex_blocks", allowed, CATALOG.extra_functions)

    def test_fingerprint_and_glossary(self):
        self.assertEqual(len(CATALOG.fingerprint), 16)
        self.assertIn("glossary[13]{term,meaning}:", CATALOG.glossary_text())


if __name__ == "__main__":
    unittest.main()
