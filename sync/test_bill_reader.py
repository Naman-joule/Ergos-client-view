"""Tests for bill_reader.py's checks, on the A65 bill for August 2026 consumption (bill no. 112630000926, issued
5 Sep 2026, OA purchase month July 2026). No API or database calls.  python -m unittest test_bill_reader"""
import datetime as dt
import unittest

from bill_reader import BillReading, Totals, TodRow, check_reading, content_blocks, needs_read


def a65_aug_2026() -> BillReading:
    rows = [
        # tod, hours, prev, cons, periphery, avail kWh, avail kVAh, extra, adjusted, billable, slab, rate, amount
        (1, "05 to 11", 232600, 228100, 127591.125, 123763.391, 124011.414, 0, 124011.414, 104088.586, -15, 5.78, 601632.03),
        (2, "11 to 17", 668600, 635400, 446314.136, 432924.712, 433792.297, 0, 433792.297, 201607.703, 0, 6.80, 1370932.38),
        (3, "17 to 23", 292000, 288300, 69812.197, 67717.831, 67853.538, 0, 67853.538, 220446.462, 15, 7.82, 1723891.33),
        (4, "23 to 05", 254400, 255900, 37120.788, 36007.164, 36079.323, 0, 36079.323, 219820.677, 0, 6.80, 1494780.60),
    ]
    tod = [TodRow(tod=r[0], hours=r[1], prev_kvah=r[2], consumption_kvah=r[3], oa_periphery_kwh=r[4], available_kwh=r[5],
                  available_kvah=r[6], extra_prev_kvah=r[7], adjusted_kvah=r[8], billable_kvah=r[9], slab_pct=r[10],
                  rate=r[11], amount_rs=r[12]) for r in rows]
    return BillReading(
        kind="oa_adjustment", bill_no="112630000926", bill_date="2026-09-05", bill_month="2026-09",
        consumption_month="2026-08", oa_month="2026-07", line_loss_pct=3, power_factor=0.998, fppa_pct=-7.93,
        ed_pct=7.5, rebate_pct=1, billable_demand_kva=3750, fixed_rate_per_kva=290, energy_rs=5191236.35,
        fixed_rs=1087500.00, minimum_rs=0, excess_demand_rs=0, low_pf_rs=0, ed_rs=433562.44, lpsc_rs=0,
        current_bill_rs=6712298.79, fppa_rs=-497903.79, arrear_rs=0, rebate_rs=57808.33, net_payable_rs=6214394.99,
        tod=tod,
        totals=Totals(prev_kvah=1447600, consumption_kvah=1407700, oa_periphery_kwh=680838.246, available_kwh=660413.099,
                      available_kvah=661736.572, adjusted_kvah=661736.572, billable_kvah=745963.428),
        notes=None)


class ChecksTest(unittest.TestCase):
    def test_a65_bill_passes(self):
        checks = check_reading(a65_aug_2026(), "2026-08")
        bad = [(c.name, c.detail) for c in checks if not c.ok]
        self.assertEqual(bad, [])
        names = {c.name for c in checks}
        for n in ("FPPA", "electricity duty", "rebate", "current bill", "net payable", "energy charges",
                  "TOD-1 billable", "TOD-3 amount", "Σ oa_periphery_kwh"):
            self.assertIn(n, names)

    def test_fppa_inside_current_bill(self):
        # Sandila's layout (bill 7191 of 8 Dec 2026, Nov 2026 consumption): the current bill already has FPPA in it,
        # and the net payable is the current bill less the due-date rebate, rounded to the rupee
        r = a65_aug_2026()
        r.energy_rs, r.fixed_rs, r.ed_rs, r.minimum_rs = 3273048.76, 522000.00, 275178.99, 0
        r.fppa_rs, r.current_bill_rs, r.rebate_rs, r.net_payable_rs, r.arrear_rs = -125995.62, 3944232.12, 36690.53, 3907542.00, None
        by = {c.name: c for c in check_reading(r, "2026-08")}
        self.assertTrue(by["current bill"].ok, by["current bill"].detail)
        self.assertIn("FPPA is inside", by["current bill"].detail)
        self.assertTrue(by["net payable"].ok, by["net payable"].detail)
        r.net_payable_rs = r.current_bill_rs                    # printed before the rebate: also adds up
        by = {c.name: c for c in check_reading(r, "2026-08")}
        self.assertTrue(by["net payable"].ok, by["net payable"].detail)
        r.net_payable_rs = 2832881.00                           # an unread arrear or credit: still needs review
        by = {c.name: c for c in check_reading(r, "2026-08")}
        self.assertFalse(by["net payable"].ok)

    def test_current_bill_matching_neither_layout_fails(self):
        r = a65_aug_2026()
        r.current_bill_rs += 50000
        bad = {c.name for c in check_reading(r, "2026-08") if not c.ok}
        self.assertIn("current bill", bad)

    def test_misread_figure_fails(self):
        r = a65_aug_2026()
        r.tod[1].billable_kvah = 210607.703          # one digit misread
        bad = {c.name for c in check_reading(r, "2026-08") if not c.ok}
        self.assertIn("TOD-2 billable", bad)
        self.assertIn("TOD-2 amount", bad)
        self.assertIn("Σ billable_kvah", bad)

    def test_wrong_month(self):
        bad = {c.name for c in check_reading(a65_aug_2026(), "2026-09") if not c.ok}
        self.assertEqual(bad, {"consumption month", "OA month"})

    def test_missing_figure_fails(self):
        r = a65_aug_2026()
        r.ed_rs = None
        bad = {c.name for c in check_reading(r, "2026-08") if not c.ok}
        self.assertIn("electricity duty", bad)

    def test_other_kind_is_not_checked(self):
        r = BillReading.model_validate({**a65_aug_2026().model_dump(), "kind": "other", "tod": []})
        self.assertEqual(check_reading(r, "2026-07"), [])

    def test_zero_ed_is_accepted(self):
        r = a65_aug_2026()
        r.ed_rs = 0.0
        r.current_bill_rs -= 433562.44
        r.net_payable_rs -= 433562.44
        self.assertEqual([c.name for c in check_reading(r, "2026-08") if not c.ok], [])

    def test_excess_demand_left_out_of_fppa_ed_rebate(self):
        # Haldiram B1, Sep 2026 consumption: excess demand ₹1,16,841 is billed but not in the FPPA / ED / rebate base
        r = a65_aug_2026()
        r.energy_rs, r.fixed_rs, r.excess_demand_rs = 3254685.19, 580420.50, 116841.0
        r.fppa_pct, r.fppa_rs, r.ed_rs, r.rebate_rs = -5.24, -200959.54, 272560.96, 36341.46
        bad = {c.name for c in check_reading(r, "2026-08") if not c.ok}
        self.assertFalse(bad & {"FPPA", "electricity duty", "rebate"}, bad)


class PlumbingTest(unittest.TestCase):
    def test_needs_read(self):
        up = dt.datetime(2026, 9, 6, tzinfo=dt.timezone.utc)
        base = {"ids": [5, 9], "uploaded": up, "status": "read", "source_bill_ids": [9, 5], "source_uploaded_at": up}
        self.assertFalse(needs_read(base, False))
        self.assertTrue(needs_read({**base, "status": None}, False))
        self.assertTrue(needs_read({**base, "ids": [5, 9, 12]}, False))
        self.assertTrue(needs_read({**base, "uploaded": up + dt.timedelta(hours=1)}, False))
        self.assertFalse(needs_read({**base, "status": "corrected", "ids": [5]}, False))
        self.assertTrue(needs_read({**base, "status": "corrected"}, True))

    def test_content_blocks(self):
        blocks = content_blocks([("bill.pdf", "application/pdf", b"%PDF-1.4"), ("scan.jpeg", "image/jpeg", b"\xff\xd8")])
        self.assertEqual([b["type"] for b in blocks], ["text", "document", "text", "image", "text"])
        self.assertEqual(blocks[3]["source"]["media_type"], "image/jpeg")



class WireTest(unittest.TestCase):
    def test_schema_has_no_nullable_fields(self):
        import json
        from bill_reader import BillReadingWire
        text = json.dumps(BillReadingWire.model_json_schema())
        self.assertNotIn("anyOf", text)
        self.assertNotIn('"null"', text)

    def test_from_wire_parses_text(self):
        from bill_reader import from_wire
        w = {"kind": "oa_adjustment", "bill_no": "112630000926", "bill_date": "2026-09-05", "bill_month": "2026-09",
             "consumption_month": "2026-08", "oa_month": "2026-07", "line_loss_pct": "3", "power_factor": "0.998",
             "fppa_pct": "-7.93", "ed_pct": "7.5", "rebate_pct": "1", "billable_demand_kva": "", "fixed_rate_per_kva": "",
             "energy_rs": "57,15,180.04", "fixed_rs": "", "minimum_rs": "", "excess_demand_rs": "", "low_pf_rs": "",
             "ed_rs": "", "lpsc_rs": "", "current_bill_rs": "", "fppa_rs": "-497903.79", "arrear_rs": "0",
             "rebate_rs": "", "net_payable_rs": "6214394.99", "notes": "",
             "tod": [{"tod": 1, "hours": "05 to 11", "prev_kvah": "", "consumption_kvah": "228100", "oa_periphery_kwh": "127591.125",
                      "available_kwh": "", "available_kvah": "", "extra_prev_kvah": "", "adjusted_kvah": "", "billable_kvah": "x",
                      "slab_pct": "-15", "rate": "", "amount_rs": ""}],
             "totals": {"prev_kvah": "", "consumption_kvah": "1407700", "oa_periphery_kwh": "", "available_kwh": "",
                        "available_kvah": "", "adjusted_kvah": "", "billable_kvah": ""}}
        r = from_wire(w)
        self.assertEqual(r.energy_rs, 5715180.04)
        self.assertEqual(r.fppa_pct, -7.93)
        self.assertIsNone(r.fixed_rs)
        self.assertEqual(r.tod[0].consumption_kvah, 228100)
        self.assertEqual(r.tod[0].slab_pct, -15)
        self.assertIsNone(r.tod[0].billable_kvah)
        self.assertIn("TOD-1 billable_kvah", r.notes)
        self.assertEqual(r.totals.consumption_kvah, 1407700)

    def test_figures_are_kept_with_their_page_boxes(self):
        from bill_reader import from_wire
        w = {"kind": "other", "figures": [{"key": "tod.2.amount", "file": "a.pdf", "page": 1,
                                           "x": 0.61, "y": 0.42, "w": 0.09, "h": 0.015}]}
        r = from_wire(w)
        self.assertEqual(len(r.figures), 1)
        self.assertEqual((r.figures[0].key, r.figures[0].page), ("tod.2.amount", 1))
        self.assertEqual(r.figures[0].x, 0.61)
        self.assertEqual(from_wire({"kind": "other"}).figures, [])


class TargetAndPagesTest(unittest.TestCase):
    def test_target_without_reading_tables_is_refused(self):
        from bill_reader import reading_table_present

        class Row(dict):
            pass

        class Cur:
            def __init__(self, ok):
                self.ok = ok

            def fetchone(self):
                return Row(ok=self.ok)

        class Conn:
            def __init__(self, ok):
                self.ok = ok

            def execute(self, sql):
                return Cur(self.ok)

        self.assertFalse(reading_table_present(Conn(False)))
        self.assertTrue(reading_table_present(Conn(True)))

    def test_image_is_one_jpeg_page(self):
        import io
        from PIL import Image
        from bill_reader import render_bill_pages
        buf = io.BytesIO()
        Image.new("RGB", (300, 400), "white").save(buf, "JPEG")
        out = render_bill_pages([("scan.jpg", "image/jpeg", buf.getvalue())], [7])
        self.assertEqual(list(out), [7])
        page, width, height, jpg = out[7][0]
        self.assertEqual((page, width, height), (1, 300, 400))
        self.assertEqual(jpg[:2], b"\xff\xd8")

    def test_unreadable_file_is_left_out(self):
        from bill_reader import render_bill_pages
        self.assertEqual(render_bill_pages([("bad.pdf", "application/pdf", b"not a pdf")], [9]), {})


if __name__ == "__main__":
    unittest.main()
