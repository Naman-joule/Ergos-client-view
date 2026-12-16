"""Tests for iex_dor.py. No network and no database: the IEX response is a small copy of a real day's report."""

from __future__ import annotations

import datetime as dt
import unittest

import iex_dor


def block(period: str, qty: float, rate: float = 3000.0) -> dict:
    return {"Period": period, "QtyInMW": qty, "RateMWh": rate, "AmountIn": -qty * rate * 0.25}


# 15-Sep-2026, portfolio N2UP0AEV0003 (IEX's own figures; money paid is negative, as IEX prints it)
DAY = {
    "DeliveryDate": "15-Sep-2026",
    "Market": "RTM",
    "Category": {
        "FundsPayinPayout": -37897.77,
        "Charges": {
            "NLDCApplicationFees": -6.76, "CTUTransmissionCharges": -6129.12,
            "NLDCSchedulingOperatingChargesBuy": -12.00, "NLDCSchedulingOperatingChargesSell": 0.0,
            "STUTransmissionCharges": -3690.00, "DistributionCharges": -11181.60,
            "AnyOtherCharges": 0.0, "SLDCSchedulingandOperatingCharges": -1500.00,
            "ALDCSchedulingandOperatingCharges": 0.0,
        },
        "Fees": -240.00,
        "GSTDetails": {"IGST": -43.20, "SGST": 0.0, "CGST": 0.0, "UTGST": 0.0},
        "Total": -60700.45,
    },
    "DailyTradeReport": {
        "TradeDetails": [block("00:00 - 00:15", 4.0), block("00:15 - 00:30", 4.0), block("00:30 - 00:45", -2.0)],
    },
}


def body(days: list[dict]) -> dict:
    return {"ResponseStatus": {"Code": "CNSAPI-200", "Message": "Success"}, "ResponseBody": {"DOR": days}}


class ParseDorTests(unittest.TestCase):
    def setUp(self) -> None:
        self.row = iex_dor.parse_dor(body([DAY]), "RTM", "N2UP0AEV0003")[0]

    def test_identity_and_date(self) -> None:
        self.assertEqual(self.row["market"], "RTM")
        self.assertEqual(self.row["portfolio_id"], "N2UP0AEV0003")
        self.assertEqual(self.row["delivery_date"], dt.date(2026, 9, 15))

    def test_money_is_stored_positive_as_the_uploaded_reports_store_it(self) -> None:
        self.assertEqual(self.row["energy_rs"], 37897.77)
        self.assertEqual(self.row["ctu_rs"], 6129.12)
        self.assertEqual(self.row["fees_rs"], 240.00)
        self.assertEqual(self.row["gst_rs"], 43.20)
        self.assertEqual(self.row["total_rs"], 60700.45)

    def test_components_add_up_to_the_total(self) -> None:
        parts = ("energy_rs", "nldc_application_rs", "ctu_rs", "nldc_scheduling_rs", "stu_rs", "distribution_rs",
                 "other_rs", "sldc_rs", "fees_rs", "gst_rs")
        self.assertAlmostEqual(sum(self.row[p] for p in parts), self.row["total_rs"], places=2)

    def test_volumes_from_the_15_minute_blocks(self) -> None:
        # 4 MW + 4 MW bought for a quarter hour each = 2.0 MWh; 2 MW sold for a quarter hour = 0.5 MWh
        self.assertEqual(self.row["buy_mwh"], 2.0)
        self.assertEqual(self.row["sell_mwh"], 0.5)
        self.assertEqual(self.row["traded_mwh"], 2.5)

    def test_no_data_is_no_rows(self) -> None:
        self.assertEqual(iex_dor.parse_dor({"ResponseStatus": {"Code": "CNSAPI-200"}, "ResponseBody": None}, "DAM", "x"), [])
        self.assertEqual(iex_dor.parse_dor(body([]), "DAM", "x"), [])

    def test_total_falls_back_to_the_funds_when_missing(self) -> None:
        day = {**DAY, "Category": {"FundsPayinPayout": -100.0}}
        row = iex_dor.parse_dor(body([day]), "DAM", "x")[0]
        self.assertEqual(row["total_rs"], 100.0)


class GdamShapeTests(unittest.TestCase):
    """GDAM reports its purchases and sales separately, not in DailyTradeReport."""

    def test_purchase_and_sale_reports_give_the_volumes(self) -> None:
        day = {
            "DeliveryDate": "04-Dec-2026",
            "Category": {"FundsPayinPayout": -8181.37, "Total": -8181.37},
            "DailyTradePurchaseReport": {"TradePurchaseDetails": [
                {"Period": "08:45 - 09:00", "QtyInMW": 0.3, "RateMWh": 3600.0, "AmountIn": -270.0},
                {"Period": "09:00 - 09:15", "QtyInMW": 0.3, "RateMWh": 3100.0, "AmountIn": -232.5},
                {"Period": "09:15 - 09:30", "QtyInMW": 0.0, "RateMWh": 2700.0, "AmountIn": 0.0},
            ]},
            "DailyTradeSellReport": {"TradeSellDetails": [
                {"Period": "10:00 - 10:15", "HydroQtyMW": 0.0, "WindQtyMW": 0.5, "DREQtyMW": 0.0,
                 "OtherREQtyMW": 0.0, "RateMWh": 1000.0, "AmountIn": 125.0},
            ]},
        }
        self.assertEqual(iex_dor.trade_quantities(day), (0.15, 0.125))
        row = iex_dor.parse_dor(body([day]), "GDAM", "N2UP0AEV0007")[0]
        self.assertEqual((row["buy_mwh"], row["sell_mwh"], row["traded_mwh"]), (0.15, 0.125, 0.275))
        self.assertEqual(row["total_rs"], 8181.37)

    def test_purchase_volume_matches_iex_total(self) -> None:
        # 20-Nov-2026 GDAM, N2UP0AEV0007: IEX gives TotalTradeQtyInMWh 2.33 for 31 blocks of 0.3 MW
        day = {"DeliveryDate": "20-Nov-2026", "DailyTradePurchaseReport": {"TradePurchaseDetails": [
            {"Period": f"b{i}", "QtyInMW": 0.3, "RateMWh": 1.0, "AmountIn": 0.0} for i in range(31)]}}
        self.assertEqual(iex_dor.trade_quantities(day)[0], 2.325)


class BlockTests(unittest.TestCase):
    def test_block_numbers(self) -> None:
        self.assertEqual(iex_dor.block_no("00:00 - 00:15"), 1)
        self.assertEqual(iex_dor.block_no("08:45 - 09:00"), 36)
        self.assertEqual(iex_dor.block_no("23:45 - 24:00"), 96)

    def test_rtm_buy_and_sell_blocks(self) -> None:
        day = {"DeliveryDate": "10-Sep-2026", "DailyTradeReport": {"TradeDetails": [
            {"Period": "00:00 - 00:15", "QtyInMW": 0.0, "RateMWh": 3000.0, "AmountIn": 0.0},
            {"Period": "00:15 - 00:30", "QtyInMW": 2.0, "RateMWh": 3000.0, "AmountIn": -1500.0},
            {"Period": "00:30 - 00:45", "QtyInMW": -1.0, "RateMWh": 2500.0, "AmountIn": 625.0},
        ]}}
        rows = iex_dor.parse_blocks(body([day]), "RTM", "N2UP0AEV0003")
        self.assertEqual([(r["block_no"], r["buy_mw"], r["sell_mw"], r["buy_rs"], r["sell_rs"]) for r in rows],
                         [(2, 2.0, 0.0, 1500.0, 0.0), (3, 0.0, 1.0, 0.0, 625.0)])
        self.assertEqual(rows[0]["rate_rs_mwh"], 3000.0)

    def test_gdam_purchase_and_sale_merge_per_block(self) -> None:
        day = {"DeliveryDate": "04-Dec-2026",
               "DailyTradePurchaseReport": {"TradePurchaseDetails": [
                   {"Period": "08:45 - 09:00", "QtyInMW": 0.3, "RateMWh": 3600.0, "AmountIn": -270.0}]},
               "DailyTradeSellReport": {"TradeSellDetails": [
                   {"Period": "08:45 - 09:00", "HydroQtyMW": 0.0, "WindQtyMW": 0.2, "DREQtyMW": 0.0,
                    "OtherREQtyMW": 0.0, "RateMWh": 3600.0, "AmountIn": 180.0}]}}
        rows = iex_dor.parse_blocks(body([day]), "GDAM", "N2UP0AEV0007")
        self.assertEqual(len(rows), 1)
        self.assertEqual((rows[0]["buy_mw"], rows[0]["sell_mw"], rows[0]["buy_rs"], rows[0]["sell_rs"]),
                         (0.3, 0.2, 270.0, 180.0))

    def test_blocks_add_up_to_the_day_totals(self) -> None:
        day = {"DeliveryDate": "20-Nov-2026", "DailyTradePurchaseReport": {"TradePurchaseDetails": [
            {"Period": f"{h:02d}:{m:02d} - x", "QtyInMW": 0.3, "RateMWh": 1.0, "AmountIn": -1.0}
            for h in range(2) for m in (0, 15, 30)]}}
        rows = iex_dor.parse_blocks(body([day]), "GDAM", "N2UP0AEV0007")
        buy_mwh = sum(r["buy_mw"] for r in rows) * iex_dor.BLOCK_HOURS
        self.assertAlmostEqual(buy_mwh, iex_dor.trade_quantities(day)[0], places=4)


class AllocateTests(unittest.TestCase):
    def test_day_charges_are_spread_over_buy_blocks_by_mw(self) -> None:
        day = {"DeliveryDate": "01-Sep-2026", "DailyTradeReport": {"TradeDetails": [
            {"Period": "00:00 - 00:15", "QtyInMW": 1.0, "RateMWh": 3000.0, "AmountIn": -750.0},
            {"Period": "00:15 - 00:30", "QtyInMW": 3.0, "RateMWh": 3000.0, "AmountIn": -2250.0},
        ]}, "Category": {"FundsPayinPayout": -3000.0, "Charges": {"CTUTransmissionCharges": -400.0},
                         "Fees": -100.0, "GSTDetails": {"IGST": -18.0}, "Total": -3518.0}}
        body_ = body([day])
        blocks = iex_dor.parse_blocks(body_, "RTM", "N2UP0AEV0003")
        rows = iex_dor.parse_dor(body_, "RTM", "N2UP0AEV0003")
        iex_dor.allocate_charges(blocks, rows)
        # charges = 3518 - 3000 = 518, split 1:3 by MW
        self.assertEqual([b["buy_rs"] for b in blocks], [750.0 + 129.5, 2250.0 + 388.5])
        self.assertAlmostEqual(sum(b["buy_rs"] for b in blocks), rows[0]["total_rs"], places=2)


class ResponseTests(unittest.TestCase):
    def test_success_and_no_data_pass(self) -> None:
        self.assertIsNotNone(iex_dor.check_response({"ResponseStatus": {"Code": "CNSAPI-200", "Message": "ok"}}))
        self.assertIsNotNone(iex_dor.check_response({"ResponseStatus": {"Code": "CNSAPI-200"}, "ResponseBody": None}))

    def test_error_codes_are_fetch_errors(self) -> None:
        with self.assertRaises(iex_dor.FetchError):
            iex_dor.check_response({"ResponseStatus": {"Code": "CNSAPI-518", "Message": "Invalid Market"}})
        with self.assertRaises(iex_dor.FetchError):
            iex_dor.check_response(None)


class DatesAndWindowsTests(unittest.TestCase):
    def test_iex_date_round_trip(self) -> None:
        d = dt.date(2026, 12, 1)
        self.assertEqual(iex_dor.iex_date(d), "01-Dec-2026")
        self.assertEqual(iex_dor.parse_iex_date(iex_dor.iex_date(d)), d)

    def test_month_windows(self) -> None:
        self.assertEqual(iex_dor.month_window("2028-02"), (dt.date(2028, 2, 1), dt.date(2028, 2, 29)))
        self.assertEqual(iex_dor.month_window("2026-12"), (dt.date(2026, 12, 1), dt.date(2026, 12, 31)))
        self.assertEqual(iex_dor.month_window("2026-09")[1], dt.date(2026, 9, 30))

    def test_months_back_crosses_the_year(self) -> None:
        self.assertEqual(iex_dor.months_back(3, dt.date(2026, 1, 15)), ["2025-11", "2025-12", "2026-01"])
        self.assertEqual(iex_dor.months_back(1, dt.date(2026, 9, 2)), ["2026-09"])


class PlanTests(unittest.TestCase):
    def test_one_portfolio_per_plant_only(self) -> None:
        plants = [(1, ["N2UP0AEV0003"]), (7, ["N2UP0AEV0001", "N2UP0AEV0009"]), (13, ["N2UP0AEV0002"])]
        self.assertEqual(iex_dor.plan_targets(plants), [(1, "N2UP0AEV0003"), (13, "N2UP0AEV0002")])

    def test_plant_9_is_never_planned(self) -> None:
        # plant 9 shares portfolio N2UP0AEV0001 with plant 7; its purchases stay on plant 7
        self.assertEqual(iex_dor.plan_targets([(7, ["N2UP0AEV0001"]), (9, ["N2UP0AEV0001"])]), [(7, "N2UP0AEV0001")])


if __name__ == "__main__":
    unittest.main()
