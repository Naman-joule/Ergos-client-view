"""Store the IEX day-ahead obligation report (DOR) for every plant's portfolio, in every market it trades in.

For each plant with one active IEX portfolio (plant_market_mapping), for each month in the window, for DAM (1), RTM (5)
and GDAM (6), this reads the IEX DOR API and writes one row per plant, market and delivery day into iex_dor_day. A month
IEX answers is brought up to date: days IEX no longer lists for that plant and market are removed, so revisions reach the
savings. A month that fails is logged and left as it was, and the run exits 1.

Environment:
    TARGET_DATABASE_URL       the app's database, as owner (writes iex_dor_day)
    IEX_DOR_LOGIN_USER_ID     the IEX login id for the DOR API
    IEX_DOR_BEARER_TOKEN      the IEX bearer token
    IEX_DOR_COOKIE            optional, sent as the Cookie header if IEX asks for one

Usage:
    python iex_dor.py                      the last 3 months, every plant
    python iex_dor.py --months 13          the last 13 months
    python iex_dor.py --plant 7 --month 2026-09
    python iex_dor.py --dry-run            fetch and print the counts; write nothing
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import logging
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from dotenv import find_dotenv, load_dotenv

sync_dir = Path(__file__).resolve().parent
load_dotenv(find_dotenv(usecwd=True))
load_dotenv(sync_dir / ".env")
load_dotenv(sync_dir.parent / ".env")

log = logging.getLogger("iex_dor")

DOR_URL = "https://energx.iexindia.com/cns/api/idamrtm/v1/dor"
# IEX's Market codes for the markets a plant trades in: 1 = DAM, 5 = RTM, 6 = GDAM. Code 7 is valid but has no data
# for these portfolios, so it is not fetched. The web app's route uses the same list.
MARKETS: tuple[tuple[int, str], ...] = ((1, "DAM"), (5, "RTM"), (6, "GDAM"))
BLOCK_HOURS = 0.25  # a 15-minute block: MW x 0.25 = MWh
MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
TIMEOUT_S = 30


class FetchError(Exception):
    """IEX did not give a usable report for this month and market."""


def iex_date(d: dt.date) -> str:
    """IEX's date format: 01-Sep-2026."""
    return f"{d.day:02d}-{MONTHS[d.month - 1]}-{d.year}"


def parse_iex_date(s: str) -> dt.date:
    """Reads IEX's 15-Sep-2026. The month name is matched by hand, so the locale does not matter."""
    day, mon, year = s.split("-")
    return dt.date(int(year), MONTHS.index(mon) + 1, int(day))


def month_window(ym: str) -> tuple[dt.date, dt.date]:
    """First and last day of a 'YYYY-MM' month."""
    y, m = (int(x) for x in ym.split("-"))
    first = dt.date(y, m, 1)
    nxt = dt.date(y + (m == 12), m % 12 + 1, 1)
    return first, nxt - dt.timedelta(days=1)


def months_back(n: int, today: dt.date) -> list[str]:
    """The current month and the n - 1 before it, oldest first, as 'YYYY-MM'."""
    out = []
    y, m = today.year, today.month
    for _ in range(n):
        out.append(f"{y:04d}-{m:02d}")
        m -= 1
        if m == 0:
            y, m = y - 1, 12
    return sorted(out)


def paid(v: float | None) -> float:
    """IEX prints money paid as a minus; the table stores positive rupees, as the uploaded reports do."""
    return round(-(v or 0.0) + 0.0, 2)


def trade_quantities(d: dict) -> tuple[float, float]:
    """(bought, sold) MWh for one delivery day. A 15-minute block's MW x 0.25 = MWh.

    IEX reports the trades in two shapes. RTM and DAM come as one list (DailyTradeReport.TradeDetails) with signed
    quantities: buy positive, sell negative. GDAM comes as a purchase report (DailyTradePurchaseReport.TradePurchaseDetails,
    positive MW) and a sale report (DailyTradeSellReport.TradeSellDetails, split by source: hydro, wind, DRE and other RE).
    A day can carry either shape or both."""
    bought = sold = 0.0
    for b in ((d.get("DailyTradeReport") or {}).get("TradeDetails") or []):
        q = b.get("QtyInMW") or 0.0
        if q > 0:
            bought += q
        elif q < 0:
            sold -= q
    for b in ((d.get("DailyTradePurchaseReport") or {}).get("TradePurchaseDetails") or []):
        bought += b.get("QtyInMW") or 0.0
    for b in ((d.get("DailyTradeSellReport") or {}).get("TradeSellDetails") or []):
        sold += sum(b.get(k) or 0.0 for k in ("HydroQtyMW", "WindQtyMW", "DREQtyMW", "OtherREQtyMW"))
    return round(bought * BLOCK_HOURS, 4), round(sold * BLOCK_HOURS, 4)


def block_no(period: str) -> int:
    """1..96 for a period label such as "08:45 - 09:00" (block 1 is 00:00 - 00:15)."""
    hh, mm = period.split(" ")[0].split(":")
    return (int(hh) * 60 + int(mm)) // 15 + 1


def parse_blocks(body: dict, market: str, portfolio_id: str) -> list[dict]:
    """One row per delivery day and 15-minute block that has a purchase or a sale. Columns match iex_dor_block.

    Money is positive rupees on both sides: buy_rs is what was paid, sell_rs what was received (IEX prints both with a
    sign; the sign is dropped and the side is kept in buy_mw / sell_mw). Sources are merged per block the same way
    trade_quantities sums them, so the blocks add up to the day's totals in iex_dor_day."""
    days = ((body or {}).get("ResponseBody") or {}).get("DOR") or []
    out = []
    for d in days:
        date = parse_iex_date(d["DeliveryDate"])
        blocks: dict[int, dict] = {}

        def slot(period: str) -> dict:
            return blocks.setdefault(block_no(period), {"buy_mw": 0.0, "sell_mw": 0.0, "buy_rs": 0.0, "sell_rs": 0.0, "rate": None})

        for b in ((d.get("DailyTradeReport") or {}).get("TradeDetails") or []):
            q, amt = b.get("QtyInMW") or 0.0, b.get("AmountIn") or 0.0
            s = slot(b["Period"])
            if q > 0:
                s["buy_mw"] += q
                s["buy_rs"] += abs(amt)
            elif q < 0:
                s["sell_mw"] -= q
                s["sell_rs"] += abs(amt)
            s["rate"] = s["rate"] or b.get("RateMWh")
        for b in ((d.get("DailyTradePurchaseReport") or {}).get("TradePurchaseDetails") or []):
            s = slot(b["Period"])
            s["buy_mw"] += b.get("QtyInMW") or 0.0
            s["buy_rs"] += abs(b.get("AmountIn") or 0.0)
            s["rate"] = s["rate"] or b.get("RateMWh")
        for b in ((d.get("DailyTradeSellReport") or {}).get("TradeSellDetails") or []):
            s = slot(b["Period"])
            s["sell_mw"] += sum((b.get(k) or 0.0) for k in ("HydroQtyMW", "WindQtyMW", "DREQtyMW", "OtherREQtyMW"))
            s["sell_rs"] += abs(b.get("AmountIn") or 0.0)
            s["rate"] = s["rate"] or b.get("RateMWh")

        for n in sorted(blocks):
            s = blocks[n]
            if not (s["buy_mw"] or s["sell_mw"]):
                continue
            out.append({
                "market": market, "delivery_date": date, "block_no": n, "portfolio_id": portfolio_id,
                "buy_mw": round(s["buy_mw"], 4), "sell_mw": round(s["sell_mw"], 4),
                "rate_rs_mwh": round(s["rate"], 2) if s["rate"] is not None else None,
                "buy_rs": round(s["buy_rs"], 2), "sell_rs": round(s["sell_rs"], 2),
            })
    return out


def parse_dor(body: dict, market: str, portfolio_id: str) -> list[dict]:
    """One row per delivery day in a DOR response. Columns match iex_dor_day."""
    days = ((body or {}).get("ResponseBody") or {}).get("DOR") or []
    rows = []
    for d in days:
        cat = d.get("Category") or {}
        ch = cat.get("Charges") or {}
        gst = cat.get("GSTDetails") or {}
        buy, sell = trade_quantities(d)
        funds = cat.get("FundsPayinPayout") or 0.0
        total = cat.get("Total")
        rows.append({
            "market": market,
            "delivery_date": parse_iex_date(d["DeliveryDate"]),
            "portfolio_id": portfolio_id,
            "energy_rs": paid(funds),
            "nldc_application_rs": paid(ch.get("NLDCApplicationFees")),
            "ctu_rs": paid(ch.get("CTUTransmissionCharges")),
            "nldc_scheduling_rs": paid((ch.get("NLDCSchedulingOperatingChargesBuy") or 0.0)
                                       + (ch.get("NLDCSchedulingOperatingChargesSell") or 0.0)),
            "stu_rs": paid(ch.get("STUTransmissionCharges")),
            "distribution_rs": paid(ch.get("DistributionCharges")),
            "other_rs": paid((ch.get("AnyOtherCharges") or 0.0) + (ch.get("ALDCSchedulingandOperatingCharges") or 0.0)),
            "sldc_rs": paid(ch.get("SLDCSchedulingandOperatingCharges")),
            "fees_rs": paid(cat.get("Fees")),
            "gst_rs": paid(sum((gst.get(k) or 0.0) for k in ("IGST", "SGST", "CGST", "UTGST"))),
            "total_rs": paid(total if total is not None else funds),
            "buy_mwh": round(buy, 4),
            "sell_mwh": round(sell, 4),
            "traded_mwh": round(buy + sell, 4),
        })
    return rows


def check_response(body: dict | None) -> dict:
    """A response is usable when IEX says it succeeded. 'No data found' is a success with no days."""
    if not isinstance(body, dict):
        raise FetchError("IEX sent a report in a form ergOS does not read")
    status = body.get("ResponseStatus") or {}
    code = status.get("Code")
    if code and code != "CNSAPI-200":
        raise FetchError(f"IEX: {status.get('Message', 'the report failed')}")
    return body


def fetch_month(login: str, token: str, cookie: str | None, portfolio_id: str, market_code: int,
                first: dt.date, last: dt.date) -> dict:
    params = urllib.parse.urlencode({
        "FromDate": iex_date(first), "ToDate": iex_date(last), "PortfolioId": portfolio_id,
        "ReportType": "JSON", "Market": str(market_code), "WithISTS": "0",
    })
    headers = {"LoginUserId": login, "Authorization": f"Bearer {token}"}
    if cookie:
        headers["Cookie"] = cookie
    req = urllib.request.Request(f"{DOR_URL}?{params}", headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT_S) as res:
            body = json.load(res)
    except urllib.error.HTTPError as e:
        raise FetchError(f"IEX returned {e.code}") from e
    except (urllib.error.URLError, TimeoutError, ValueError) as e:
        raise FetchError(f"IEX did not answer: {type(e).__name__}") from e
    return check_response(body)


# Plants that get no IEX data here. Plant 9 (CHITRAKOOT SUNSURE) shares portfolio N2UP0AEV0001 with plant 7 (A65), and
# the purchases are attributed to plant 7; storing them again under plant 9 would double count.
NO_IEX_PLANTS = {9}


def plan_targets(mapping_rows: list[tuple[int, list[str]]]) -> list[tuple[int, str]]:
    """(plant, portfolio) for each plant with exactly one active portfolio. Plants with more than one are skipped,
    and plants in NO_IEX_PLANTS are skipped."""
    out = []
    for plant_id, portfolios in mapping_rows:
        if plant_id in NO_IEX_PLANTS:
            continue
        if len(portfolios) == 1:
            out.append((plant_id, portfolios[0]))
        else:
            log.warning("plant %s has %d active IEX portfolios; skipped (the report needs one)", plant_id, len(portfolios))
    return out


UPSERT = """
INSERT INTO iex_dor_day (plant_id, market, delivery_date, portfolio_id, energy_rs, nldc_application_rs, ctu_rs,
  nldc_scheduling_rs, stu_rs, distribution_rs, other_rs, sldc_rs, fees_rs, gst_rs, total_rs, buy_mwh, sell_mwh,
  traded_mwh, fetched_at)
VALUES (%(plant_id)s, %(market)s, %(delivery_date)s, %(portfolio_id)s, %(energy_rs)s, %(nldc_application_rs)s,
  %(ctu_rs)s, %(nldc_scheduling_rs)s, %(stu_rs)s, %(distribution_rs)s, %(other_rs)s, %(sldc_rs)s, %(fees_rs)s,
  %(gst_rs)s, %(total_rs)s, %(buy_mwh)s, %(sell_mwh)s, %(traded_mwh)s, now())
ON CONFLICT (plant_id, market, delivery_date) DO UPDATE SET
  portfolio_id = EXCLUDED.portfolio_id, energy_rs = EXCLUDED.energy_rs,
  nldc_application_rs = EXCLUDED.nldc_application_rs, ctu_rs = EXCLUDED.ctu_rs,
  nldc_scheduling_rs = EXCLUDED.nldc_scheduling_rs, stu_rs = EXCLUDED.stu_rs,
  distribution_rs = EXCLUDED.distribution_rs, other_rs = EXCLUDED.other_rs, sldc_rs = EXCLUDED.sldc_rs,
  fees_rs = EXCLUDED.fees_rs, gst_rs = EXCLUDED.gst_rs, total_rs = EXCLUDED.total_rs,
  buy_mwh = EXCLUDED.buy_mwh, sell_mwh = EXCLUDED.sell_mwh, traded_mwh = EXCLUDED.traded_mwh,
  fetched_at = now()
"""

BLOCK_INSERT = """
INSERT INTO iex_dor_block (plant_id, market, delivery_date, block_no, portfolio_id, buy_mw, sell_mw, rate_rs_mwh,
  buy_rs, sell_rs, fetched_at)
VALUES (%(plant_id)s, %(market)s, %(delivery_date)s, %(block_no)s, %(portfolio_id)s, %(buy_mw)s, %(sell_mw)s,
  %(rate_rs_mwh)s, %(buy_rs)s, %(sell_rs)s, now())
"""

def allocate_charges(blocks: list[dict], days: list[dict]) -> None:
    """Add each delivery day's charges (its total less its energy) to that day's purchase blocks, in proportion to MW,
    so a block's buy_rs is its landed cost. IEX reports the charges per day, not per block; the trade records spread
    them the same way (plant 7, Sep 2026: every block agrees to the paisa). Sell-only days have no purchase to carry them."""
    by_day = {(d["market"], d["delivery_date"]): d for d in days}
    buy_mw: dict[tuple, float] = {}
    for b in blocks:
        k = (b["market"], b["delivery_date"])
        buy_mw[k] = buy_mw.get(k, 0.0) + b["buy_mw"]
    for b in blocks:
        if b["buy_mw"] <= 0:
            continue
        k = (b["market"], b["delivery_date"])
        d = by_day.get(k)
        if d is None:
            continue
        charges = d["total_rs"] - d["energy_rs"]
        b["buy_rs"] = round(b["buy_rs"] + charges * b["buy_mw"] / buy_mw[k], 2)


# A month's blocks are replaced as a whole, so a block IEX no longer lists does not linger.
BLOCK_CLEAR = """
DELETE FROM iex_dor_block
 WHERE plant_id = %(plant_id)s AND market = %(market)s AND delivery_date BETWEEN %(first)s AND %(last)s
"""

# Days IEX no longer lists for this plant, market and month are removed, so a revised or withdrawn day does not linger.
PRUNE = """
DELETE FROM iex_dor_day
 WHERE plant_id = %(plant_id)s AND market = %(market)s
   AND delivery_date BETWEEN %(first)s AND %(last)s
   AND NOT (delivery_date = ANY(%(dates)s::date[]))
"""


def run(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--months", type=int, default=3, help="how many months back, the current one included (default 3)")
    ap.add_argument("--plant", type=int, help="only this plant")
    ap.add_argument("--month", help="only this month, YYYY-MM")
    ap.add_argument("--dry-run", action="store_true", help="fetch and print the counts; write nothing")
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

    login = os.environ.get("IEX_DOR_LOGIN_USER_ID")
    token = os.environ.get("IEX_DOR_BEARER_TOKEN")
    cookie = os.environ.get("IEX_DOR_COOKIE") or None
    db_url = os.environ.get("TARGET_DATABASE_URL")
    if not login or not token or not db_url:
        log.error("IEX_DOR_LOGIN_USER_ID, IEX_DOR_BEARER_TOKEN and TARGET_DATABASE_URL must be set")
        return 2

    import psycopg
    from psycopg.rows import dict_row

    months = [args.month] if args.month else months_back(args.months, dt.date.today())
    failed = done = 0
    with psycopg.connect(db_url, row_factory=dict_row) as conn:
        for table, migration in (("iex_dor_day", "024_iex_dor_day.sql"), ("iex_dor_block", "025_iex_dor_block.sql")):
            if conn.execute("SELECT to_regclass(%s) AS t", (f"public.{table}",)).fetchone()["t"] is None:
                log.error("TARGET_DATABASE_URL has no %s table: apply db/migrations/%s first", table, migration)
                return 2
        mapping = conn.execute(
            "SELECT plant_id, array_agg(DISTINCT portfolio_id ORDER BY portfolio_id) AS portfolios "
            "FROM plant_market_mapping WHERE is_active GROUP BY plant_id ORDER BY plant_id").fetchall()
        # End the read-only transaction now: the writes below must commit one by one, not nest inside this one.
        conn.commit()
        targets = plan_targets([(r["plant_id"], r["portfolios"]) for r in mapping])
        if args.plant is not None:
            targets = [t for t in targets if t[0] == args.plant]

        for plant_id, portfolio_id in targets:
            for ym in months:
                first, last = month_window(ym)
                for market_code, market in MARKETS:
                    try:
                        body = fetch_month(login, token, cookie, portfolio_id, market_code, first, last)
                    except FetchError as e:
                        failed += 1
                        log.error("plant %s %s %s: %s; kept as it was", plant_id, ym, market, e)
                        continue
                    rows = parse_dor(body, market, portfolio_id)
                    blocks = parse_blocks(body, market, portfolio_id)
                    allocate_charges(blocks, rows)
                    for r in rows:
                        r["plant_id"] = plant_id
                    for r in blocks:
                        r["plant_id"] = plant_id
                    if args.dry_run:
                        log.info("plant %s %s %s: %d days, %d blocks (dry run)", plant_id, ym, market, len(rows), len(blocks))
                        continue
                    with conn.transaction():
                        for r in rows:
                            conn.execute(UPSERT, r)
                        conn.execute(PRUNE, {"plant_id": plant_id, "market": market, "first": first, "last": last,
                                             "dates": [r["delivery_date"] for r in rows]})
                        conn.execute(BLOCK_CLEAR, {"plant_id": plant_id, "market": market, "first": first, "last": last})
                        for r in blocks:
                            conn.execute(BLOCK_INSERT, r)
                    done += 1
                    log.info("plant %s %s %s: %d days, %d blocks stored", plant_id, ym, market, len(rows), len(blocks))
    log.info("done: %d stored, %d failed", done, failed)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(run())
