"""Tests for upsldc_energy_account.py: which months the scheduled run loads. No network and no database."""

from __future__ import annotations

import datetime as dt
import unittest

import upsldc_energy_account as u


def rep(year: int, month: int, version: int = 1) -> u.Report:
    return u.Report(month, year, version, f"/eass/x/{year}-{month:02d}-v{version}.pdf")


class YearsTest(unittest.TestCase):
    def test_january_to_march_also_checks_last_year(self):
        self.assertEqual(u.years_to_check(dt.date(2027, 1, 10)), [2026, 2027])
        self.assertEqual(u.years_to_check(dt.date(2027, 3, 31)), [2026, 2027])

    def test_from_april_only_this_year(self):
        self.assertEqual(u.years_to_check(dt.date(2027, 4, 1)), [2027])
        self.assertEqual(u.years_to_check(dt.date(2026, 12, 23)), [2026])


class ToLoadTest(unittest.TestCase):
    def test_new_month_is_loaded(self):
        listed = [rep(2026, 10), rep(2026, 11)]
        self.assertEqual(u.to_load(listed, {(2026, 10): 1}), [listed[1]])

    def test_stored_month_same_version_is_skipped(self):
        self.assertEqual(u.to_load([rep(2026, 11, 2)], {(2026, 11): 2}), [])

    def test_revised_month_is_loaded_again(self):
        listed = [rep(2026, 11, 2)]
        self.assertEqual(u.to_load(listed, {(2026, 11): 1}), listed)

    def test_same_month_of_another_year_is_not_confused(self):
        listed = [rep(2025, 12), rep(2026, 12)]
        self.assertEqual(u.to_load(listed, {(2025, 12): 1}), [listed[1]])


class PlantsTest(unittest.TestCase):
    def test_ten_plants_each_with_its_own_generator(self):
        self.assertEqual(len(u.PLANTS), 10)
        self.assertEqual(len(set(u.PLANTS.values())), 10)
        self.assertEqual(u.PLANTS[7], 945)       # Haldiram A65
        self.assertEqual(u.PLANTS[13], 1065)     # Bharatiyam Beverages
        self.assertEqual(u.PLANTS[18], 962)      # Haldiram Sandila


class MonthSetTest(unittest.TestCase):
    def test_ranges_and_lists(self):
        self.assertEqual(u.month_set("1-3,5"), {1, 2, 3, 5})
        self.assertIsNone(u.month_set(None))


if __name__ == "__main__":
    unittest.main()
