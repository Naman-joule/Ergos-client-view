"""Unit tests for sync.py and tables.py: no network, no database."""
import datetime as dt
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import sync  # noqa: E402
from tables import BY_NAME  # noqa: E402


class ForecastTableConfig(unittest.TestCase):
    def test_processed_forecast_data_is_in_fast_tier(self):
        t = BY_NAME["processed_forecast_data"]
        self.assertEqual(t.mode, "window")
        self.assertIn("fast", t.tiers)
        self.assertEqual(t.date_column, "date")
        self.assertEqual(t.plant_column, "plant_id")
        self.assertEqual(t.source_name, "proccessed_forecast_data")

    def test_source_query_uses_source_name(self):
        t = BY_NAME["processed_forecast_data"]
        q = sync.source_query(t, ["id", "timestamp", "date", "plant_id"], dt.date(2026, 12, 13))
        rendered = q.as_string(None)
        self.assertIn('FROM "proccessed_forecast_data"', rendered)
        self.assertIn('"date" >= %(since)s', rendered)
        self.assertIn('"plant_id" = ANY(%(plants)s)', rendered)

    def test_plan_columns_reads_source_name_and_target_name(self):
        t = BY_NAME["processed_forecast_data"]
        src, tgt = MagicMock(), MagicMock()
        cols = {
            "id": (True, False),
            "timestamp": (True, False),
            "date": (True, False),
            "plant_id": (True, False),
        }
        with patch.object(sync, "columns", side_effect=[cols, cols]) as mock_cols:
            planned = sync.plan_columns(t, src, tgt)
        self.assertEqual(planned, ["id", "timestamp", "date", "plant_id"])
        self.assertEqual(mock_cols.call_args_list[0].args, (src, "proccessed_forecast_data"))
        self.assertEqual(mock_cols.call_args_list[1].args, (tgt, "processed_forecast_data"))

    def test_plant_market_mapping_config(self):
        t = BY_NAME["plant_market_mapping"]
        self.assertEqual(t.mode, "upsert")
        self.assertEqual(t.tiers, frozenset({"fast", "slow"}))
        self.assertEqual(t.pk, ("id",))
        self.assertEqual(t.plant_column, "plant_id")


class TargetUrlResolution(unittest.TestCase):
    def test_prefers_target_database_url(self):
        with patch.dict(os.environ, {
            "TARGET_DATABASE_URL": "postgresql+psycopg2://u:p@target/db",
            "NEW_DATABASE_URL": "postgresql://u:p@new/db",
        }, clear=True):
            self.assertEqual(sync.target_url(), "postgresql://u:p@target/db")

    def test_falls_back_to_new_database_url(self):
        with patch.dict(os.environ, {"NEW_DATABASE_URL": "postgresql://u:p@new/db"}, clear=True):
            self.assertEqual(sync.target_url(), "postgresql://u:p@new/db")

    def test_raises_when_neither_is_set(self):
        with patch.dict(os.environ, {}, clear=True):
            with self.assertRaises(SystemExit):
                sync.target_url()


if __name__ == "__main__":
    unittest.main()
