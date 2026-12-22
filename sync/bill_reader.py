"""DISCOM bills -> reporting database: Claude reads each uploaded bill (PDF or scan) into electricity_bill_reading and
electricity_bill_reading_tod (migration 020).

A plant's consumption month can hold several files (electricity_bill, migration 017); they are read together, in one
request. The PVVNL "Open Access Adjustment Bill" for consumption month M+1 sets the OA units bought in month M (at the
periphery, after STU loss) against the month's consumption, ToD slot by slot, and bills the rest from the grid. Its
figures are checked against each other before they are saved (checks below); a failed check saves the reading as
'needs_review'. A reading an admin corrected in the app ('corrected') is left alone unless --force.

    python sync/bill_reader.py                       # cron: months with no reading, or whose files changed
    python sync/bill_reader.py --plant 7 --month 2026-08 --dry-run
    python sync/bill_reader.py --force               # read every bill again, corrected ones included

Exit status 1 if any month could not be read.

Environment:
    TARGET_DATABASE_URL       reporting DB as owner
    ELECTRICITY_BILL_FTP_URL  ftp:// or ftps://user:pass@host:21/ (the account the app uploads bills with)
    ANTHROPIC_API_KEY         or a profile from `ant auth login`
"""
from __future__ import annotations

import argparse
import base64
import datetime as dt
import io
import json
import logging
import os
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Literal, Optional, Union, get_args, get_origin
from urllib.parse import unquote, urlparse

from dotenv import find_dotenv, load_dotenv
from pydantic import BaseModel, Field, create_model

sync_dir = Path(__file__).resolve().parent
load_dotenv(find_dotenv(usecwd=True))
load_dotenv(sync_dir / ".env")
load_dotenv(sync_dir.parent / ".env")

log = logging.getLogger("bill_reader")

MODEL = "claude-opus-5-5"
MAX_IMAGE_BYTES = 3_500_000   # the API takes images up to 5 MB once base64-encoded


# ---------------------------------------------------------------------------------------------------------------
# what Claude returns
# ---------------------------------------------------------------------------------------------------------------

class TodRow(BaseModel):
    tod: int = Field(description="ToD slot number as printed: 1 for TOD-1, 2 for TOD-2 …")
    hours: Optional[str] = Field(description='The slot\'s hours as printed, e.g. "05 to 11"')
    prev_kvah: Optional[float] = Field(description="MONTHLY CONSUMPTION for the OA purchase month, kVAh")
    consumption_kvah: Optional[float] = Field(description="MONTHLY CONSUMPTION for the consumption month, kVAh")
    oa_periphery_kwh: Optional[float] = Field(description="OA UNITS AT PERIPHERY, kWh purchased")
    available_kwh: Optional[float] = Field(description="AVAILABLE FOR CONSUMER, considering line loss, kWh")
    available_kvah: Optional[float] = Field(description="AVAILABLE FOR CONSUMER, converted to kVAh (kWh ÷ PF)")
    extra_prev_kvah: Optional[float] = Field(description="Extra purchased OA units carried in from the month before, kVAh")
    adjusted_kvah: Optional[float] = Field(description="Final adjustable units, kVAh")
    billable_kvah: Optional[float] = Field(description="BILLABLE CONSUMPTION AT DISTRIBUTION LICENSEE, kVAh")
    slab_pct: Optional[float] = Field(description="The slot's ToD rebate or surcharge in the EC calculation, % (e.g. -15, 0, 15)")
    rate: Optional[float] = Field(description="The slot's energy charge rate in the EC calculation, ₹ per unit")
    amount_rs: Optional[float] = Field(description="The slot's energy charge amount in the EC calculation, ₹")


class Totals(BaseModel):
    prev_kvah: Optional[float]
    consumption_kvah: Optional[float]
    oa_periphery_kwh: Optional[float]
    available_kwh: Optional[float]
    available_kvah: Optional[float]
    adjusted_kvah: Optional[float]
    billable_kvah: Optional[float]


class FigureBox(BaseModel):
    key: str = Field(description="Which figure: a charge key from the list in the prompt, e.g. energy, fppa, tod.2.amount")
    file: str = Field(description="The file it is printed in, as named at 'File:' in the request")
    page: int = Field(description="Page of that file, from 1")
    x: float = Field(description="Left edge of the box, as a fraction of the page width (0 to 1)")
    y: float = Field(description="Top edge of the box, as a fraction of the page height (0 to 1)")
    w: float = Field(description="Width of the box, as a fraction of the page width")
    h: float = Field(description="Height of the box, as a fraction of the page height")


class BillReading(BaseModel):
    kind: Literal["oa_adjustment", "other"] = Field(
        description="'oa_adjustment' for an Open Access Adjustment / Settlement bill with the OA units table; else 'other'")
    bill_no: Optional[str]
    bill_date: Optional[str] = Field(description="YYYY-MM-DD")
    bill_month: Optional[str] = Field(description="Bill month as printed, as YYYY-MM")
    consumption_month: Optional[str] = Field(description="Consumption month, YYYY-MM")
    oa_month: Optional[str] = Field(description="OA purchase month, YYYY-MM")
    line_loss_pct: Optional[float] = Field(description="Line loss %, e.g. 3")
    power_factor: Optional[float] = Field(description="Power factor, e.g. 0.998")
    fppa_pct: Optional[float] = Field(description="FPPA surcharge %, signed, e.g. -7.93")
    ed_pct: Optional[float] = Field(description="Electricity duty %, e.g. 7.5")
    rebate_pct: Optional[float] = Field(description="Due date rebate %, e.g. 1")
    billable_demand_kva: Optional[float]
    fixed_rate_per_kva: Optional[float] = Field(description="Fixed charges rate, ₹ per kVA")
    energy_rs: Optional[float] = Field(description="Energy Charges, ₹")
    fixed_rs: Optional[float] = Field(description="Fixed Charges, ₹")
    minimum_rs: Optional[float] = Field(description="Minimum Charges, ₹")
    excess_demand_rs: Optional[float] = Field(description="Excess Demand Charges, ₹")
    low_pf_rs: Optional[float] = Field(description="Low Power factor Surcharge, ₹")
    ed_rs: Optional[float] = Field(description="Electricity Duty, ₹")
    lpsc_rs: Optional[float] = Field(description="Late Payment Surcharge, ₹")
    current_bill_rs: Optional[float] = Field(description="Current Bill Amount, ₹")
    fppa_rs: Optional[float] = Field(description="FPPA Surcharge amount, ₹, signed")
    arrear_rs: Optional[float] = Field(description="Total Arrear, ₹")
    rebate_rs: Optional[float] = Field(description="Due date rebate amount, ₹ (positive)")
    net_payable_rs: Optional[float] = Field(description="Net Payable Amount, ₹, to the paisa where printed")
    tod: list[TodRow] = Field(description="The consumption table, one row per ToD slot, without the Total row")
    totals: Optional[Totals] = Field(description="The consumption table's Total row")
    notes: Optional[str] = Field(description="Anything unreadable or ambiguous, in a sentence or two; else null")
    figures: list[FigureBox] = Field(default_factory=list,
                                     description="Where each printed figure sits on its page, as the prompt describes")


# Structured output allows at most 16 nullable fields, so the request asks for each optional figure as text ("" when
# not printed): the bill prints text anyway. from_wire() turns it back into a BillReading.
_OPTIONAL_TEXT = 'Exactly as printed, without commas or currency signs; "" if not printed or not readable'


def _optional_inner(ann):
    if get_origin(ann) is Union and type(None) in get_args(ann):
        return next(a for a in get_args(ann) if a is not type(None))
    return None


def _wire_model(model: type[BaseModel], name: str, nested: dict) -> type[BaseModel]:
    fields = {}
    for k, f in model.model_fields.items():
        inner = _optional_inner(f.annotation)
        if k in nested:
            fields[k] = (nested[k], Field(description=f.description))
        elif inner in (float, str):
            fields[k] = (str, Field(description=f"{f.description}. {_OPTIONAL_TEXT}" if f.description else _OPTIONAL_TEXT))
        else:
            fields[k] = (f.annotation, f)
    return create_model(name, __doc__=model.__doc__, **fields)


TodRowWire = _wire_model(TodRow, "TodRow", {})
TotalsWire = _wire_model(Totals, "Totals", {})
BillReadingWire = _wire_model(BillReading, "BillReading",
                              {"tod": list[TodRowWire], "totals": TotalsWire, "figures": list[FigureBox]})


def _from_wire(model: type[BaseModel], data: dict, bad: list[str], where: str) -> dict:
    out = {}
    for k, f in model.model_fields.items():
        v = data.get(k)
        inner = _optional_inner(f.annotation)
        if isinstance(v, str) and inner in (float, str):
            v = v.strip()
            if v == "":
                v = None
            elif inner is float:
                try:
                    v = float(v.replace(",", "").replace("₹", "").replace("Rs.", "").strip())
                except ValueError:
                    bad.append(f"{where}{k} = {v!r}")
                    v = None
        out[k] = v
    return out


def from_wire(w: BaseModel | dict) -> BillReading:
    """The request's all-text answer → BillReading (numbers parsed, "" → None). Unparsable numbers go into notes."""
    d = w.model_dump() if isinstance(w, BaseModel) else dict(w)
    bad: list[str] = []
    top = _from_wire(BillReading, d, bad, "")
    top["tod"] =[TodRow(**_from_wire(TodRow, t, bad, f"TOD-{t.get('tod')} ")) for t in d.get("tod") or []]
    tot = d.get("totals")
    top["totals"] = Totals(**_from_wire(Totals, tot, bad, "Total ")) if tot else None
    top["figures"] = [FigureBox(**f) for f in d.get("figures") or []]
    if bad:
        top["notes"] = "; ".join(filter(None, [top.get("notes"), "Not numbers: " + ", ".join(bad)]))
    return BillReading(**top)


PROMPT = """These are the files of one month's electricity bill for an industrial consumer in Uttar Pradesh, India \
(the DISCOM is usually PVVNL). Some are scans or photos. Read the bill into the schema.

Most are an "OPEN ACCESS ADJUSTMENT BILL" (also called a Discom Settlement / Adjusted bill, often "Annexure 2"). \
Page 1 has the Consumption Details table: one row per ToD slot (TOD-1 05 to 11, TOD-2 11 to 17, TOD-3 17 to 23, \
TOD-4 23 to 05; winter bills may use TOD-5 to TOD-8) with the columns MONTHLY CONSUMPTION for the OA purchase month and \
the consumption month (kVAh), OA UNITS AT PERIPHERY (kWh purchased), AVAILABLE FOR CONSUMER (after line loss, kWh, \
then kVAh = kWh ÷ power factor), the adjustable open access units (extra purchased OA units from the month before, \
units to be adjusted, actually adjusted, final adjustable units) and BILLABLE CONSUMPTION AT DISTRIBUTION LICENSEE \
(kVAh), and a Total row. Below it, the EC Calculation gives each slot's billed units, rate and amount, with the \
slot's rebate or surcharge % next to its name. Then Bill Details (energy, fixed, minimum and excess demand charges, \
electricity duty, low PF and late payment surcharges, current bill amount), Other Adjustment Details (FPPA \
surcharge with its %, arrears), the due date rebate, and the net payable amount.

Copy every figure exactly as printed, with all its decimals; don't round or recompute anything. Use "" for a \
figure the bill doesn't print or you can't read with confidence, and say which in notes. Months as YYYY-MM \
(e.g. "Aug-2026" → "2026-08"), dates as YYYY-MM-DD. Amounts in rupees as plain numbers (no commas); keep a minus sign \
where the bill shows one (FPPA is often negative). If the files are not an open access adjustment bill (for example \
a regular monthly bill with no OA units table), set kind to "other", fill in what applies, and leave tod empty.

Also give the figures' places on the page, in figures: one entry for each printed figure below that the bill prints, \
with the box around the printed number only (not its label), as fractions of the page's width and height, measured \
from the page's top left. Keys: energy, fixed, minimum, excess_demand, low_pf, ed (electricity duty), lpsc, \
current_bill, fppa, arrear, rebate, net_payable; and for each ToD slot N as printed (1 for TOD-1): tod.N.billable_kvah, \
tod.N.rate, tod.N.amount. Give the file name from the request and the page of that file. Leave out any you can't \
place with confidence."""


# ---------------------------------------------------------------------------------------------------------------
# checks (pure)
# ---------------------------------------------------------------------------------------------------------------

@dataclass
class Check:
    name: str
    ok: bool
    detail: str

    def as_json(self) -> dict:
        return {"name": self.name, "ok": self.ok, "detail": self.detail}


def _near(a: float, b: float, tol: float) -> bool:
    return abs(a - b) <= tol


def _fmt(x: float) -> str:
    return f"{x:,.3f}".rstrip("0").rstrip(".")


def check_reading(r: BillReading, consumption_month: str) -> list[Check]:
    """The bill's own arithmetic, and its months against the month it was filed under. Only figures the bill printed
    are checked; a missing figure the calculation needs is a failed check."""
    out: list[Check] = []

    def add(name: str, ok: bool, detail: str) -> None:
        out.append(Check(name, ok, detail))

    def need(name: str, *vals) -> bool:
        if any(v is None for v in vals):
            add(name, False, "a figure it needs wasn't read")
            return False
        return True

    if r.kind != "oa_adjustment":
        return out   # a regular bill: kept for reference, no savings from it, so nothing to check
    if r.consumption_month is not None:
        add("consumption month", r.consumption_month == consumption_month,
            f"bill says {r.consumption_month}, filed under {consumption_month}")
    exp_oa = (dt.date.fromisoformat(consumption_month + "-01") - dt.timedelta(days=1)).strftime("%Y-%m")
    add("OA month", r.oa_month == exp_oa, f"bill says {r.oa_month}, expected {exp_oa}")
    add("ToD rows", len(r.tod) >= 4, f"{len(r.tod)} rows read")

    # column totals
    t = r.totals
    for col, tol in (("consumption_kvah", 1.0), ("oa_periphery_kwh", 0.05), ("available_kwh", 0.05),
                     ("available_kvah", 0.05), ("adjusted_kvah", 0.05), ("billable_kvah", 1.0)):
        total = getattr(t, col, None) if t else None
        vals = [getattr(x, col) for x in r.tod]
        if total is None or any(v is None for v in vals):
            continue
        s = sum(vals)
        add(f"Σ {col}", _near(s, total, tol), f"slots add to {_fmt(s)}, Total row {_fmt(total)}")

    # per slot
    ll, pf = r.line_loss_pct, r.power_factor
    for x in r.tod:
        n = f"TOD-{x.tod}"
        if ll is not None and x.oa_periphery_kwh is not None and x.available_kwh is not None:
            exp = x.oa_periphery_kwh * (1 - ll / 100)
            add(f"{n} available kWh", _near(exp, x.available_kwh, 0.05),
                f"{_fmt(x.oa_periphery_kwh)} × (1 − {ll}%) = {_fmt(exp)}, bill {_fmt(x.available_kwh)}")
        if pf and x.available_kwh is not None and x.available_kvah is not None:
            exp = x.available_kwh / pf
            add(f"{n} available kVAh", _near(exp, x.available_kvah, 0.05),
                f"{_fmt(x.available_kwh)} ÷ {pf} = {_fmt(exp)}, bill {_fmt(x.available_kvah)}")
        if x.consumption_kvah is not None and x.adjusted_kvah is not None and x.billable_kvah is not None:
            exp = x.consumption_kvah - x.adjusted_kvah
            # the DISCOM's own rounding can leave the printed billable units 0.5 kVAh off consumption − adjusted
            add(f"{n} billable", _near(max(exp, 0), x.billable_kvah, 1.0),
                f"{_fmt(x.consumption_kvah)} − {_fmt(x.adjusted_kvah)} = {_fmt(exp)}, bill {_fmt(x.billable_kvah)}")
        if x.billable_kvah is not None and x.rate is not None and x.amount_rs is not None:
            exp = x.billable_kvah * x.rate
            add(f"{n} amount", _near(exp, x.amount_rs, max(1.0, abs(exp) * 5e-5)),
                f"{_fmt(x.billable_kvah)} × {x.rate} = {exp:,.2f}, bill {x.amount_rs:,.2f}")

    amounts = [x.amount_rs for x in r.tod]
    if r.energy_rs is not None and amounts and all(a is not None for a in amounts):
        s = sum(amounts)
        add("energy charges", _near(s, r.energy_rs, 2.0), f"slots add to {s:,.2f}, bill {r.energy_rs:,.2f}")

    if r.billable_demand_kva is not None and r.fixed_rate_per_kva is not None and r.fixed_rs is not None:
        exp = r.billable_demand_kva * r.fixed_rate_per_kva
        add("fixed charges", _near(exp, r.fixed_rs, 1.0), f"{_fmt(r.billable_demand_kva)} kVA × ₹{r.fixed_rate_per_kva} = {exp:,.2f}, bill {r.fixed_rs:,.2f}")

    z = lambda v: v or 0.0
    # FPPA, ED and the rebate are charged on energy + fixed (+ minimum); the DISCOM leaves excess demand out
    if need("FPPA", r.fppa_pct, r.fppa_rs, r.energy_rs, r.fixed_rs):
        base = r.energy_rs + r.fixed_rs + z(r.minimum_rs)
        exp = base * r.fppa_pct / 100
        add("FPPA", _near(exp, r.fppa_rs, 2.0), f"{r.fppa_pct}% × {base:,.2f} = {exp:,.2f}, bill {r.fppa_rs:,.2f}")
    if need("electricity duty", r.ed_pct, r.ed_rs, r.energy_rs, r.fixed_rs, r.fppa_rs):
        base = r.energy_rs + r.fixed_rs + z(r.minimum_rs) + r.fppa_rs
        exp = base * r.ed_pct / 100
        if r.ed_rs == 0:
            add("electricity duty", True, "not charged on this bill (₹0)")
        else:
            add("electricity duty", _near(exp, r.ed_rs, 2.0), f"{r.ed_pct}% × {base:,.2f} = {exp:,.2f}, bill {r.ed_rs:,.2f}")
    if r.rebate_pct is not None and r.rebate_rs is not None and r.energy_rs is not None and r.fixed_rs is not None and r.fppa_rs is not None:
        base = r.energy_rs + r.fixed_rs + z(r.minimum_rs) + r.fppa_rs
        exp = base * r.rebate_pct / 100
        add("rebate", _near(exp, abs(r.rebate_rs), 2.0), f"{r.rebate_pct}% × {base:,.2f} = {exp:,.2f}, bill {abs(r.rebate_rs):,.2f}")
    # Two layouts. PVVNL (A65 and most plants): the current bill leaves FPPA out and the net payable adds it.
    # Others (Sandila): FPPA is inside the current bill, and the net payable is the current bill + arrears, printed
    # either before or after the due-date rebate and rounded to the rupee.
    fppa_inside = False
    if need("current bill", r.current_bill_rs, r.energy_rs, r.fixed_rs, r.ed_rs):
        exp = r.energy_rs + r.fixed_rs + z(r.minimum_rs) + z(r.excess_demand_rs) + r.ed_rs + z(r.low_pf_rs) + z(r.lpsc_rs)
        if _near(exp, r.current_bill_rs, 2.0):
            add("current bill", True, f"charges add to {exp:,.2f}, bill {r.current_bill_rs:,.2f}")
        elif r.fppa_rs is not None and _near(exp + r.fppa_rs, r.current_bill_rs, 2.0):
            fppa_inside = True
            add("current bill", True, f"charges {exp:,.2f} + FPPA {r.fppa_rs:,.2f} = {exp + r.fppa_rs:,.2f}, "
                f"bill {r.current_bill_rs:,.2f} (FPPA is inside the current bill on this bill)")
        else:
            add("current bill", False, f"charges add to {exp:,.2f}, bill {r.current_bill_rs:,.2f}")
    if need("net payable", r.net_payable_rs, r.current_bill_rs, r.fppa_rs):
        if fppa_inside:
            exp = r.current_bill_rs + z(r.arrear_rs)
            after = exp - abs(r.rebate_rs) if r.rebate_rs else None
            if after is not None and not _near(exp, r.net_payable_rs, 2.0) and _near(after, r.net_payable_rs, 2.0):
                add("net payable", True, f"current bill + arrears − rebate = {after:,.2f}, bill {r.net_payable_rs:,.2f}")
            else:
                add("net payable", _near(exp, r.net_payable_rs, 2.0),
                    f"current bill + arrears = {exp:,.2f}"
                    + (f" ({after:,.2f} after the rebate)" if after is not None else "") + f", bill {r.net_payable_rs:,.2f}")
        else:
            exp = r.current_bill_rs + r.fppa_rs + z(r.arrear_rs)
            add("net payable", _near(exp, r.net_payable_rs, 2.0), f"current bill + FPPA + arrears = {exp:,.2f}, bill {r.net_payable_rs:,.2f}")
    return out


# ---------------------------------------------------------------------------------------------------------------
# files and the request
# ---------------------------------------------------------------------------------------------------------------

def ftp_fetch(url: str, paths: list[str]) -> list[bytes]:
    """Download files from the bill FTP account. ftps:// uses explicit TLS."""
    import ftplib
    u = urlparse(url)
    if u.scheme not in ("ftp", "ftps"):
        raise ValueError("ELECTRICITY_BILL_FTP_URL must be ftp:// or ftps://")
    f = ftplib.FTP_TLS() if u.scheme == "ftps" else ftplib.FTP()
    f.connect(u.hostname, u.port or 21, timeout=60)
    f.login(unquote(u.username or "anonymous"), unquote(u.password or ""))
    if u.scheme == "ftps":
        f.prot_p()
    out = []
    try:
        for p in paths:
            buf = io.BytesIO()
            f.retrbinary(f"RETR {p}", buf.write)
            out.append(buf.getvalue())
    finally:
        try:
            f.quit()
        except Exception:
            f.close()
    return out


def shrink_image(data: bytes) -> tuple[bytes, str]:
    """A scan small enough for the API, as JPEG."""
    from PIL import Image
    im = Image.open(io.BytesIO(data)).convert("RGB")
    q, side = 85, max(im.size)
    while True:
        if side < max(im.size):
            im.thumbnail((side, side))
        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=q)
        if buf.tell() <= MAX_IMAGE_BYTES or side < 1200:
            return buf.getvalue(), "image/jpeg"
        side = int(side * 0.8)


def content_blocks(files: list[tuple[str, str, bytes]]) -> list[dict]:
    """(name, content type, bytes) → document / image blocks, each preceded by its file name."""
    blocks: list[dict] = []
    for name, ctype, data in files:
        blocks.append({"type": "text", "text": f"File: {name}"})
        if ctype == "application/pdf":
            blocks.append({"type": "document", "source": {"type": "base64", "media_type": "application/pdf",
                                                          "data": base64.standard_b64encode(data).decode()}})
        else:
            if len(data) > MAX_IMAGE_BYTES:
                data, ctype = shrink_image(data)
            blocks.append({"type": "image", "source": {"type": "base64", "media_type": ctype,
                                                       "data": base64.standard_b64encode(data).decode()}})
    blocks.append({"type": "text", "text": PROMPT})
    return blocks


def read_bill(client, files: list[tuple[str, str, bytes]]) -> tuple[BillReading, str]:
    """One request for all of a month's files. Returns the reading and the model that answered."""
    with client.beta.messages.stream(
        model=MODEL,
        max_tokens=32000,
        betas=["server-side-fallback-2026-07-01"],
        fallbacks="default",
        output_config={"effort": "high"},
        output_format=BillReadingWire,
        messages=[{"role": "user", "content": content_blocks(files)}],
    ) as stream:
        msg = stream.get_final_message()
    if msg.stop_reason == "refusal":
        raise RuntimeError(f"declined: {getattr(msg.stop_details, 'category', None)}")
    if msg.stop_reason == "max_tokens":
        raise RuntimeError("ran out of output tokens")
    if msg.parsed_output is None:
        raise RuntimeError(f"no structured output (stop_reason {msg.stop_reason})")
    u = msg.usage
    log.info("  %s: %s in / %s out tokens", msg.model, u.input_tokens, u.output_tokens)
    return from_wire(msg.parsed_output), msg.model


# ---------------------------------------------------------------------------------------------------------------
# database
# ---------------------------------------------------------------------------------------------------------------

# ---------------------------------------------------------------------------------------------------------------
# the bill's pages as images, for the app to show beside the calculation
# ---------------------------------------------------------------------------------------------------------------

PAGE_DPI = 200
PAGE_JPEG_QUALITY = 85


def render_pages(ctype: str, data: bytes) -> list[tuple[int, object]]:
    """The file's pages as RGB images, numbered from 1. A scan or photo is one page."""
    from PIL import Image
    if ctype != "application/pdf":
        return [(1, Image.open(io.BytesIO(data)).convert("RGB"))]
    import pypdfium2 as pdfium
    pdf = pdfium.PdfDocument(data)
    try:
        return [(i + 1, pdf[i].render(scale=PAGE_DPI / 72).to_pil().convert("RGB")) for i in range(len(pdf))]
    finally:
        pdf.close()


def page_jpeg(im) -> bytes:
    buf = io.BytesIO()
    im.save(buf, "JPEG", quality=PAGE_JPEG_QUALITY)
    return buf.getvalue()


def render_bill_pages(files: list[tuple[str, str, bytes]], ids: list[int]) -> dict[int, list[tuple[int, int, int, bytes]]]:
    """Each file's pages as JPEGs, by bill id: (page, width, height, jpeg). A file that can't be rendered is left out and
    logged; the reading still saves, and the app shows the bill's file without its pages."""
    pages: dict[int, list[tuple[int, int, int, bytes]]] = {}
    for (name, ctype, data), bill_id in zip(files, ids):
        try:
            rendered = render_pages(ctype, data)
        except Exception as e:
            log.error("  %s: pages not rendered (%s); the reading is saved without them", name, e)
            continue
        pages[bill_id] = [(p, im.width, im.height, page_jpeg(im)) for p, im in rendered]
    return pages


PENDING = """
WITH f AS (
  SELECT plant_id, bill_month, array_agg(id ORDER BY seq) AS ids, array_agg(file_path ORDER BY seq) AS paths,
         array_agg(original_name ORDER BY seq) AS names, array_agg(content_type ORDER BY seq) AS types,
         max(uploaded_at) AS uploaded
    FROM electricity_bill GROUP BY plant_id, bill_month)
SELECT f.plant_id, to_char(f.bill_month, 'YYYY-MM') AS month, f.ids, f.paths, f.names, f.types, f.uploaded,
       r.status, r.source_bill_ids, r.source_uploaded_at
  FROM f LEFT JOIN electricity_bill_reading r ON r.plant_id = f.plant_id AND r.consumption_month = f.bill_month
 WHERE (%(plant)s::int IS NULL OR f.plant_id = %(plant)s)
   AND (%(month)s::text IS NULL OR f.bill_month = (%(month)s || '-01')::date)
 ORDER BY f.plant_id, f.bill_month"""

HEADER_COLS = ["line_loss_pct", "power_factor", "fppa_pct", "ed_pct", "rebate_pct", "billable_demand_kva",
               "fixed_rate_per_kva", "energy_rs", "fixed_rs", "minimum_rs", "excess_demand_rs", "low_pf_rs", "ed_rs",
               "lpsc_rs", "current_bill_rs", "fppa_rs", "arrear_rs", "rebate_rs", "net_payable_rs"]
TOD_COLS = ["hours", "prev_kvah", "consumption_kvah", "oa_periphery_kwh", "available_kwh", "available_kvah",
            "extra_prev_kvah", "adjusted_kvah", "billable_kvah", "slab_pct", "rate", "amount_rs"]


def needs_read(row: dict, force: bool) -> bool:
    if row["status"] is None:
        return True
    if row["status"] == "corrected" and not force:
        return False
    if force:
        return True
    return sorted(row["source_bill_ids"] or []) != sorted(row["ids"]) or \
        (row["source_uploaded_at"] is not None and row["uploaded"] > row["source_uploaded_at"])


def _month_date(ym: str | None) -> dt.date | None:
    try:
        return dt.date.fromisoformat(ym + "-01") if ym else None
    except ValueError:
        return None


def _date(s: str | None) -> dt.date | None:
    try:
        return dt.date.fromisoformat(s) if s else None
    except ValueError:
        return None


def save(cur, plant_id: int, month: str, r: BillReading, checks: list[Check], model: str, ids: list[int], uploaded,
         pages: dict | None = None) -> str:
    from psycopg.types.json import Jsonb
    status = "read" if all(c.ok for c in checks) else "needs_review"
    cm = _month_date(month)
    vals = {c: getattr(r, c) for c in HEADER_COLS}
    cols = ["plant_id", "consumption_month", "oa_month", "kind", "status", "bill_no", "bill_date", *HEADER_COLS,
            "checks", "raw", "model", "source_bill_ids", "source_uploaded_at", "read_at", "corrected_by", "corrected_at"]
    params = [plant_id, cm, _month_date(r.oa_month), r.kind, status, r.bill_no, _date(r.bill_date),
              *[vals[c] for c in HEADER_COLS], Jsonb([c.as_json() for c in checks]),
              Jsonb(r.model_dump()), model,
              ids, uploaded, dt.datetime.now(dt.timezone.utc), None, None]
    sets = ", ".join(f"{c} = EXCLUDED.{c}" for c in cols[2:])
    cur.execute(f"INSERT INTO electricity_bill_reading ({', '.join(cols)}) VALUES ({', '.join(['%s'] * len(cols))}) "
                f"ON CONFLICT (plant_id, consumption_month) DO UPDATE SET {sets}", params)
    cur.execute("DELETE FROM electricity_bill_reading_tod WHERE plant_id = %s AND consumption_month = %s", (plant_id, cm))
    for x in r.tod:
        if not 1 <= x.tod <= 8:
            continue
        cur.execute(f"INSERT INTO electricity_bill_reading_tod (plant_id, consumption_month, tod, {', '.join(TOD_COLS)}) "
                    f"VALUES (%s, %s, %s, {', '.join(['%s'] * len(TOD_COLS))}) ON CONFLICT DO NOTHING",
                    [plant_id, cm, x.tod, *[getattr(x, c) for c in TOD_COLS]])
    for bill_id, bill_pages in (pages or {}).items():
        cur.execute("DELETE FROM electricity_bill_page WHERE bill_id = %s", (bill_id,))
        for page, width, height, jpg in bill_pages:
            cur.execute("INSERT INTO electricity_bill_page (bill_id, plant_id, page, width, height, jpeg) "
                        "VALUES (%s, %s, %s, %s, %s, %s)", (bill_id, plant_id, page, width, height, jpg))
    return status


# ---------------------------------------------------------------------------------------------------------------

def recheck(plant: int | None, month: str | None) -> int:
    """Re-run check_reading on the stored extraction (raw) of every reading not corrected by hand."""
    import psycopg
    from psycopg.types.json import Jsonb
    with psycopg.connect(os.environ["TARGET_DATABASE_URL"]) as conn:
        rows = conn.execute(
            """SELECT plant_id, to_char(consumption_month, 'YYYY-MM'), raw, status FROM electricity_bill_reading
               WHERE status <> 'corrected' AND (%(p)s::int IS NULL OR plant_id = %(p)s)
                 AND (%(m)s::text IS NULL OR consumption_month = (%(m)s || '-01')::date)""",
            {"p": plant, "m": month}).fetchall()
        changed = 0
        for pid, cm, raw, old in rows:
            checks = check_reading(BillReading(**raw), cm)
            status = "read" if all(c.ok for c in checks) else "needs_review"
            conn.execute("UPDATE electricity_bill_reading SET checks = %s, status = %s WHERE plant_id = %s AND consumption_month = %s",
                         [Jsonb([c.as_json() for c in checks]), status, pid, cm + "-01"])
            changed += status != old
        log.info("%s readings rechecked, %s changed status", len(rows), changed)
    return 0


def reading_table_present(conn) -> bool:
    """Whether the target database has the reading tables: the reader must write where the app reads (migration 020)."""
    return bool(conn.execute("SELECT to_regclass('public.electricity_bill_reading') IS NOT NULL AS ok").fetchone()["ok"])


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--plant", type=int)
    ap.add_argument("--month", help="consumption month, YYYY-MM")
    ap.add_argument("--force", action="store_true", help="read again, corrected readings included")
    ap.add_argument("--dry-run", action="store_true", help="read and print; write nothing")
    ap.add_argument("--recheck", action="store_true",
                    help="run the checks again on the saved readings (no API calls); corrected readings are left alone")
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    if args.recheck:
        return recheck(args.plant, args.month)

    import ftplib

    import anthropic
    import psycopg
    from psycopg.rows import dict_row

    db_url = os.environ.get("TARGET_DATABASE_URL")
    ftp_url = os.environ.get("ELECTRICITY_BILL_FTP_URL")
    if not db_url or not ftp_url:
        log.error("TARGET_DATABASE_URL and ELECTRICITY_BILL_FTP_URL must be set")
        return 2
    # Some networks stall on large uploads: give up on a stalled upload or a silent stream quickly and retry
    # (the SDK retries timeouts and 5xx). A healthy stream sends events and pings well inside 90 s.
    client = anthropic.Anthropic(timeout=anthropic.Timeout(900, connect=15, write=30, read=90), max_retries=6)

    failed = done = 0
    with psycopg.connect(db_url, row_factory=dict_row) as conn:
        if not reading_table_present(conn):
            log.error("TARGET_DATABASE_URL has no electricity_bill_reading table: point it at the app's database")
            return 2
        rows = conn.execute(PENDING, {"plant": args.plant, "month": args.month}).fetchall()
        # End the read-only transaction, so each bill's save below commits on its own. Without this, the saves
        # nest inside this open transaction and nothing is written until the whole run ends.
        conn.commit()
        todo = [r for r in rows if needs_read(r, args.force)]
        log.info("%d bill months, %d to read", len(rows), len(todo))
        for row in todo:
            pid, month = row["plant_id"], row["month"]
            log.info("plant %s, %s: %s", pid, month, ", ".join(row["names"]))
            try:
                data = ftp_fetch(ftp_url, row["paths"])
                files = list(zip(row["names"], row["types"], data))
                reading, model = read_bill(client, files)
                pages = render_bill_pages(files, row["ids"])
                log.info("  %d bill pages rendered", sum(len(v) for v in pages.values()))
                checks = check_reading(reading, month)
                bad = [c for c in checks if not c.ok]
                for c in bad:
                    log.warning("  ✗ %s: %s", c.name, c.detail)
                log.info("  %s, %d slots, %d/%d checks pass%s", reading.kind, len(reading.tod),
                         len(checks) - len(bad), len(checks), f" · {reading.notes}" if reading.notes else "")
                if args.dry_run:
                    print(json.dumps({"plant": pid, "month": month, "reading": reading.model_dump(),
                                      "checks": [c.as_json() for c in checks]}, indent=1, default=str))
                    continue
                with conn.transaction(), conn.cursor() as cur:
                    status = save(cur, pid, month, reading, checks, model, row["ids"], row["uploaded"], pages)
                log.info("  saved: %s", status)
                done += 1
            except (anthropic.APIError, RuntimeError, ValueError, *ftplib.all_errors) as e:
                failed += 1
                log.error("  could not read: %s", e)
    log.info("%d saved, %d failed", done, failed)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
