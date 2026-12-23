"""UPSLDC monthly energy account -> reporting database (table upsldc_energy_account, migration 013).

UPSLDC publishes one open-access energy account PDF per consumer and month at
https://nrt.upsldc.org/eass/portal/mis/GeneratorMEAReport.jsp. Page 4 ("TOD wise Open Access Transactions")
gives, per ToD time period, the drawee's share of inter-state (A) and intra-state (B) power, their total
(C = A + B) and the total after transmission losses. This loads those rows.

    python sync/upsldc_energy_account.py --all                 # the scheduled run: every plant in PLANTS
    python sync/upsldc_energy_account.py --all --dry-run       # what it would load; writes nothing
    python sync/upsldc_energy_account.py --gen-id 945 --plant-id 7 --year 2026 --dry-run
    python sync/upsldc_energy_account.py --gen-id 945 --plant-id 7 --year 2026 --months 11-12

--all looks at this year's reports and, until the end of March, last year's too (so December's account,
published in January, is still picked up), and downloads only months that are new or whose version is higher
than the one stored. Most runs download nothing. A plant that fails is logged and the others still load; the
run then exits 1.

--gen-id is UPSLDC's generator id (the "Select Generator" value, category OA); PLANTS below lists them.
Re-running refreshes the months it finds (one transaction, upsert), so a newly published month or a
revised version just replaces what was there.

Environment:
    TARGET_DATABASE_URL  reporting DB as owner (Supabase session pooler, port 5432)
"""
from __future__ import annotations

import argparse
import datetime as dt
import logging
import os
import re
import sys
import tempfile
import urllib.parse
import urllib.request
from dataclasses import dataclass
from decimal import Decimal
from pathlib import Path

from dotenv import find_dotenv, load_dotenv
import pdfplumber
import psycopg

sync_dir = Path(__file__).resolve().parent
load_dotenv(find_dotenv(usecwd=True))
load_dotenv(sync_dir / ".env")
load_dotenv(sync_dir.parent / ".env")

log = logging.getLogger("upsldc")

PORTAL = "https://nrt.upsldc.org"
LIST_URL = f"{PORTAL}/eass/portal/mis/GeneratorMEAReport.jsp"
MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"]
UA = {"User-Agent": "ergos-client-view upsldc loader"}

# one row of the month list: month, year, version, then the PDF link
LIST_ROW = re.compile(
    r"<td[^>]*>\s*(" + "|".join(MONTHS) + r")\s*</td>\s*<td[^>]*>\s*(\d{4})\s*</td>\s*<td[^>]*>\s*(\d+)\s*</td>"
    r".*?href=\"([^\"]+?\.pdf)\"",
    re.S | re.I,
)
NUM = r"(-?[\d,]*\.?\d+)"
# '5 hrs to 11 hrs  A  intra-state-schedules  B  C  after-losses'; some consumers' accounts (Haldiram C1) number
# the rows and dash the total: '1C 5 hrs to 11 hrs …', '- Total …'
PERIOD_ROW = re.compile(rf"^(?:\d+[A-Z]?\s+)?(\d+\s*hrs\s+to\s+\d+\s*hrs)\s+{NUM}\s+{NUM}\s+{NUM}\s+{NUM}\s+{NUM}\s*$", re.I)
TOTAL_ROW = re.compile(rf"^(?:-\s+)?Total\s+{NUM}\s+{NUM}\s+{NUM}\s+{NUM}\s+{NUM}\s*$", re.I)
TOD_HEADING = "TOD wise Open Access Transactions"

# reporting-DB plant_id -> UPSLDC generator id (category 7, OA), as named in the portal's "Select Generator" list
PLANTS: dict[int, int] = {
    1: 1078,    # Haldiram C1: Haldiram Snacks Food Private Limited C01 Sec 67 Noida
    2: 408,     # Haldiram C3: Haldiram Snacks Food Pvt Ltd C3 Sector 67 Noida
    3: 409,     # Haldiram A11: Haldiram Snacks Food Pvt Ltd A11 Sector 68 Noida
    4: 863,     # Haldiram A12A: Haldiram Snacks Food Pvt Ltd A 12 Sec 68
    7: 945,     # Haldiram A65: Haldiram Snacks Pvt ltd
    10: 862,    # Haldiram B1: Haldiram Snacks Food Pvt Ltd B 01 Sec 63
    11: 864,    # Haldiram B2: Haldiram Snacks Food Pvt Ltd B02 Sec 63
    12: 985,    # Haldiram 155: Haldiram Snacks Pvt Ltd Plot no 1 and 2 sector 155 Noida
    13: 1065,   # Bharatiyam Beverages: Bharatiyam Beverages Private Limited
    18: 962,    # Haldiram Sandila: Haldiram Snacks Manufacturing Pvt Ltd
}


@dataclass
class Report:
    month: int
    year: int
    version: int
    path: str


@dataclass
class Row:
    row_no: int
    time_period: str
    a: Decimal          # inter-state schedule at CTU-STU periphery (A)
    b: Decimal          # share of drawee from actual gross injection of intra-state generation (B)
    c: Decimal          # total share of drawee (C = A + B)
    after_losses: Decimal


def dec(s: str) -> Decimal:
    return Decimal(s.replace(",", ""))


def http(url: str, data: dict[str, str] | None = None) -> bytes:
    body = urllib.parse.urlencode(data).encode() if data is not None else None
    req = urllib.request.Request(url, data=body, headers=UA)
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()


def list_reports(gen_cat: int, gen_id: int, year: int) -> list[Report]:
    html = http(LIST_URL, {"genCat": str(gen_cat), "genID": str(gen_id), "year": str(year), "display": "display"}).decode("utf-8", "replace")
    out: dict[int, Report] = {}
    for mon, yr, ver, path in LIST_ROW.findall(html):
        if int(yr) != year:
            continue
        m = MONTHS.index(mon.upper()) + 1
        r = Report(m, int(yr), int(ver), path)
        if m not in out or r.version > out[m].version:      # keep the latest version of each month
            out[m] = r
    return [out[m] for m in sorted(out)]


def parse_tod_page(pdf_path: Path) -> tuple[list[Row], str]:
    """Rows of the ToD table (page 4 in UPSLDC's layout; found by its heading), checked against its Total row."""
    with pdfplumber.open(pdf_path) as pdf:
        pages = [(i, p.extract_text() or "") for i, p in enumerate(pdf.pages, 1)]
    hit = [(i, t) for i, t in pages if TOD_HEADING.lower() in t.lower()]
    if not hit:
        raise ValueError(f"{pdf_path.name}: no page headed '{TOD_HEADING}'")
    page_no, text = hit[0]
    entity = ""
    m = re.search(rf"{TOD_HEADING} for (.+)", text, re.I)
    if m:
        entity = m.group(1).strip()
    rows: list[Row] = []
    total = None
    for line in (l.strip() for l in text.splitlines()):
        if (pm := PERIOD_ROW.match(line)):
            tp, a, _intra_sched, b, c, after = pm.groups()
            rows.append(Row(len(rows) + 1, re.sub(r"\s+", " ", tp), dec(a), dec(b), dec(c), dec(after)))
        elif (tm := TOTAL_ROW.match(line)):
            total = [dec(v) for v in tm.groups()]
    if not rows:
        raise ValueError(f"{pdf_path.name}: page {page_no} has no time-period rows")
    if page_no != 4:
        log.warning("%s: ToD table found on page %d, not 4", pdf_path.name, page_no)
    for r in rows:
        if abs(r.a + r.b - r.c) > Decimal("0.01"):
            log.warning("%s %s: C %s != A %s + B %s", pdf_path.name, r.time_period, r.c, r.a, r.b)
    if total is None:
        log.warning("%s: no Total row to check against", pdf_path.name)
    else:
        t_a, _t_sched, t_b, t_c, t_after = total
        for name, got, want in (("A", sum(r.a for r in rows), t_a), ("B", sum(r.b for r in rows), t_b),
                                ("C", sum(r.c for r in rows), t_c), ("after losses", sum(r.after_losses for r in rows), t_after)):
            if abs(got - want) > Decimal("0.01"):
                raise ValueError(f"{pdf_path.name}: {name} rows sum to {got}, Total row says {want}")
    return rows, entity


def month_set(spec: str | None) -> set[int] | None:
    if not spec:
        return None
    out: set[int] = set()
    for part in spec.split(","):
        lo, _, hi = part.partition("-")
        out.update(range(int(lo), int(hi or lo) + 1))
    return out


def years_to_check(today: dt.date) -> list[int]:
    """This year, and last year until the end of March (last year's December is published in January)."""
    return [today.year - 1, today.year] if today.month <= 3 else [today.year]


def stored_versions(conn, plant_id: int) -> dict[tuple[int, int], int]:
    """(year, month) -> report version already stored for the plant."""
    rows = conn.execute("SELECT year, month, max(coalesce(report_version, 0)) FROM upsldc_energy_account"
                        " WHERE plant_id = %s GROUP BY year, month", (plant_id,)).fetchall()
    return {(y, m): v for y, m, v in rows}


def to_load(listed: list[Report], stored: dict[tuple[int, int], int]) -> list[Report]:
    """The listed months that are new, or published again in a higher version than the one stored."""
    return [r for r in listed if r.version > stored.get((r.year, r.month), 0)]


def fetch(reports: list[Report]) -> list[tuple[Report, list[Row]]]:
    parsed: list[tuple[Report, list[Row]]] = []
    with tempfile.TemporaryDirectory(prefix="upsldc-") as tmp:
        for r in reports:
            f = Path(tmp) / f"{r.year}-{r.month:02d}.pdf"
            f.write_bytes(http(PORTAL + r.path))
            rows, entity = parse_tod_page(f)
            parsed.append((r, rows))
            log.info("  %s %d v%d · %s · %d rows", MONTHS[r.month - 1], r.year, r.version, entity, len(rows))
    return parsed


def save(conn, plant_id: int, gen_id: int, parsed: list[tuple[Report, list[Row]]]) -> None:
    """Replaces each month's rows for the plant, all in one transaction."""
    with conn.transaction():
        for r, rows in parsed:
            # a revised month may have fewer rows: clear it first so no stale row survives
            conn.execute("DELETE FROM upsldc_energy_account WHERE plant_id = %s AND year = %s AND month = %s",
                         (plant_id, r.year, r.month))
            for x in rows:
                conn.execute(
                    """INSERT INTO upsldc_energy_account
                         (plant_id, upsldc_gen_id, year, month, row_no, time_period, inter_state_schedule_mwh,
                          intra_state_share_mwh, total_share_mwh, total_share_after_losses_mwh, report_version, source_pdf)
                       VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
                    (plant_id, gen_id, r.year, r.month, x.row_no, x.time_period, x.a, x.b, x.c, x.after_losses,
                     r.version, r.path))


def run_all(url: str | None, gen_cat: int, dry_run: bool, today: dt.date) -> int:
    """The scheduled run: every plant in PLANTS, new or revised months only."""
    if not url:
        log.error("TARGET_DATABASE_URL is not set")
        return 1
    years = years_to_check(today)
    failed = loaded = 0
    with psycopg.connect(url, autocommit=True) as conn:
        for plant_id, gen_id in PLANTS.items():
            try:
                listed = [r for y in years for r in list_reports(gen_cat, gen_id, y)]
                todo = to_load(listed, stored_versions(conn, plant_id))
                log.info("plant %d (UPSLDC %d): %d months published, %d to load", plant_id, gen_id, len(listed), len(todo))
                if not todo:
                    continue
                parsed = fetch(todo)
                if not dry_run:
                    save(conn, plant_id, gen_id, parsed)
                loaded += len(parsed)
            except Exception as e:      # one plant's failure must not stop the others
                failed += 1
                log.error("plant %d (UPSLDC %d) failed: %s", plant_id, gen_id, e)
    log.info("%s %d months, %d plants failed", "would load" if dry_run else "loaded", loaded, failed)
    return 1 if failed else 0


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--all", action="store_true", help="every plant in PLANTS, new or revised months only")
    p.add_argument("--gen-id", type=int, help="UPSLDC generator id (genID)")
    p.add_argument("--gen-cat", type=int, default=7, help="UPSLDC generator category (default 7 = OA)")
    p.add_argument("--plant-id", type=int, help="reporting-DB plant_id the rows belong to")
    p.add_argument("--year", type=int)
    p.add_argument("--months", help="e.g. 1-11 or 3,5 (default: every month UPSLDC has published)")
    p.add_argument("--dry-run", action="store_true", help="parse and print; write nothing")
    args = p.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

    url = os.environ.get("TARGET_DATABASE_URL")
    if args.all:
        return run_all(url, args.gen_cat, args.dry_run, dt.date.today())
    if args.gen_id is None or args.plant_id is None or args.year is None:
        p.error("give --all, or --gen-id, --plant-id and --year")

    wanted = month_set(args.months)
    reports = [r for r in list_reports(args.gen_cat, args.gen_id, args.year) if wanted is None or r.month in wanted]
    if not reports:
        log.error("UPSLDC lists no %d reports for generator %d (category %d)", args.year, args.gen_id, args.gen_cat)
        return 1
    parsed = fetch(reports)
    for r, rows in parsed:
        for x in rows:
            print(f"{r.year}-{r.month:02d}  {x.time_period:<18} A={x.a:>12}  B={x.b:>12}  C={x.c:>12}  after losses={x.after_losses:>12}")
    if args.dry_run:
        log.info("dry run: nothing written")
        return 0
    if not url:
        log.error("TARGET_DATABASE_URL is not set")
        return 1
    with psycopg.connect(url) as conn:
        save(conn, args.plant_id, args.gen_id, parsed)
    log.info("loaded %d months, %d rows for plant %d", len(parsed), sum(len(x) for _, x in parsed), args.plant_id)
    return 0


if __name__ == "__main__":
    sys.exit(main())
