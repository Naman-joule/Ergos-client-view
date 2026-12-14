"""Parser tests for ctu_losses.py: no network, no database.   python -m unittest sync/test_ctu_losses.py"""
import datetime as dt
import sys
import unittest
from decimal import Decimal
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from ctu_losses import Listed, Loss, current_years, parse_notice, pick, settle_period, title_period  # noqa: E402

ALL_INDIA_2026 = """Grid Controller of India Limited
National Load Despatch Centre
Applicable Transmission Loss
Revision No: 1 Date :12-12-2026
All India transmission loss for the period from 14-12-2026 to 20-12-2026 would be as follows:
All India transmission Loss (in %) 4.07
a. Sum of injection into the ISTS at regional nodes for previous week = 16350.23 MU
"""

# Nov 2020: Unicode hyphens in the dates, no revision line
FIRST_2020 = """All India transmission loss for the period from 09‐11‐2020 to 15‐11‐2020 would be as follows:
All India transmission Loss (in %) 3.57"""

POC_2020 = """Region I II III IV V VI VII VIII IX
Northern 2.54 2.29 2.04 1.79 1.54 1.29 1.04 0.79 0.54
The slab rate for POC losses for each region for the period 31.08.2020–06.09.2020 would be as follows:"""


class ParseNotice(unittest.TestCase):
    def test_all_india(self):
        self.assertEqual(parse_notice(ALL_INDIA_2026), Loss(dt.date(2026, 12, 14), dt.date(2026, 12, 20), Decimal("4.07"), 1))

    def test_first_notices_2020(self):
        self.assertEqual(parse_notice(FIRST_2020), Loss(dt.date(2020, 11, 9), dt.date(2020, 11, 15), Decimal("3.57"), 0))

    def test_pre_2020_slab_notice_is_skipped(self):
        self.assertIsNone(parse_notice(POC_2020))

    def test_unreadable(self):
        with self.assertRaises(ValueError):
            parse_notice("Applicable Transmission Loss\nscanned image")
        with self.assertRaises(ValueError):   # a loss, but no period
            parse_notice("All India transmission Loss (in %) 4.07")
        with self.assertRaises(ValueError):   # backwards period
            parse_notice(ALL_INDIA_2026.replace("to 20-12-2026", "to 10-12-2026"))


class Pick(unittest.TestCase):
    def test_highest_revision_then_latest_notice(self):
        wk = (dt.date(2026, 12, 14), dt.date(2026, 12, 20))
        f = lambda i, d: Listed(i, "20261412-2012" if i < 3 else "20260712-1312", d, "")
        got = pick([(f(1, dt.date(2026, 12, 12)), Loss(*wk, Decimal("4.07"), 1)),
                    (f(2, dt.date(2026, 12, 13)), Loss(*wk, Decimal("4.10"), 0)),
                    (f(3, dt.date(2026, 12, 5)), Loss(dt.date(2026, 12, 7), dt.date(2026, 12, 13), Decimal("3.90"), 0))])
        self.assertEqual([(k, v.loss_pct) for k, v in got.items()],
                         [((dt.date(2026, 12, 7), dt.date(2026, 12, 13)), Decimal("3.90")), (wk, Decimal("4.07"))])
        same_rev = pick([(f(1, dt.date(2026, 12, 12)), Loss(*wk, Decimal("4.07"), 0)),
                         (f(2, dt.date(2026, 12, 13)), Loss(*wk, Decimal("4.10"), 0))])
        self.assertEqual(same_rev[wk].loss_pct, Decimal("4.10"))


class Misdated(unittest.TestCase):
    D = dt.date

    def test_title_period(self):
        self.assertEqual(title_period("20261412-2012"), (self.D(2026, 12, 14), self.D(2026, 12, 20)))
        self.assertEqual(title_period("20272712-0201"), (self.D(2027, 12, 27), self.D(2028, 1, 2)))   # across the year
        self.assertIsNone(title_period("20262912-0401"))         # 29 Dec 2026 is a Tuesday
        self.assertIsNone(title_period("20251603-1003"))         # DD and MM swapped in the title
        self.assertEqual(title_period("20211204 -1804"), (self.D(2021, 4, 12), self.D(2021, 4, 18)))

    def test_eight_day_period_takes_the_title_week(self):
        x = settle_period(Listed(1, "20212308-2908", None, ""), Loss(self.D(2021, 8, 22), self.D(2021, 8, 29), Decimal("3.02"), 0))
        self.assertEqual((x.from_date, x.to_date), (self.D(2021, 8, 23), self.D(2021, 8, 29)))

    def test_notice_under_the_wrong_title_loses(self):
        wk = (self.D(2022, 3, 7), self.D(2022, 3, 13))
        got = pick([(Listed(18701, "20220703-1303", self.D(2022, 7, 3), ""), Loss(*wk, Decimal("3.63"), 0)),
                    (Listed(18700, "20221403-2003", self.D(2022, 3, 14), ""), Loss(*wk, Decimal("3.40"), 0))])
        self.assertEqual(got[wk].loss_pct, Decimal("3.63"))


class Years(unittest.TestCase):
    def test_current_and_last_financial_year(self):
        self.assertEqual(current_years(dt.date(2026, 12, 14)), ["2026-27", "2025-26"])
        self.assertEqual(current_years(dt.date(2027, 3, 31)), ["2026-27", "2025-26"])
        self.assertEqual(current_years(dt.date(2027, 4, 1)), ["2027-28", "2026-27"])


if __name__ == "__main__":
    unittest.main()
