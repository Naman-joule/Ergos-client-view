"""CTU (ISTS) transmission loss from Grid-India -> reporting database, table ctu_transmission_loss (migration 018).

Grid-India's NLDC publishes one "Applicable Transmission Loss" notice (a PDF) a week at
https://grid-india.in/en/markets/transmission-losses, filled from Grid-India's public API (webapi.grid-india.in,
file type TRANSMISSION_LOSSES), listed by financial year. Since 2 Nov 2020 (CERC Sharing Regulations 2020) each
notice gives one all-India loss % for a week, Monday to Sunday; that is what is stored: from_date, to_date, loss_pct.
Earlier notices give regional PoC slab rates instead, and are skipped.

    python sync/ctu_losses.py              # cron: notices from 4 weeks before the latest stored week onward
    python sync/ctu_losses.py --all        # every notice since Nov 2020 (first load, or to re-check everything)
    python sync/ctu_losses.py --dry-run    # read and print; write nothing

When a week has several notices (a revision), the highest revision wins, then the latest. A week's row is written
only when it is new or its loss % changed. Exit status 1 if the newest notice could not be read.

Environment:
    TARGET_DATABASE_URL  reporting DB as owner (Supabase session pooler, port 5432)
"""
from __future__ import annotations

import argparse
import datetime as dt
import io
import json
import logging
import os
import re
import sys
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from decimal import Decimal
from pathlib import Path

from dotenv import find_dotenv, load_dotenv

sync_dir = Path(__file__).resolve().parent
load_dotenv(find_dotenv(usecwd=True))
load_dotenv(sync_dir / ".env")
load_dotenv(sync_dir.parent / ".env")

log = logging.getLogger("ctu_losses")

API = "https://webapi.grid-india.in/api/v1"
CDN = "https://webcdn.grid-india.in/"
FILE_TYPE = "TRANSMISSION_LOSSES"
UA = {"User-Agent": "ergos-client-view ctu-loss loader", "Content-Type": "application/json"}
FIRST_YEAR = 2019                  # the all-India loss starts 2 Nov 2020; Grid-India lists that first notice under 2019-20
LOOKBACK = dt.timedelta(days=28)   # re-read notices this far before the latest stored week, for revisions
MAX_PAGES = 2
MAX_BYTES = 40 << 20
DATE = r"(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{4})"


# ---------------------------------------------------------------------------------------------------------------
# reading a notice (pure: text in, figures out)
# ---------------------------------------------------------------------------------------------------------------

@dataclass
class Loss:
    from_date: dt.date
    to_date: dt.date
    loss_pct: Decimal
    revision: int


def parse_notice(text: str) -> Loss | None:
    """The week and all-India loss % of one notice. None for a pre-2020 regional slab notice. Raises ValueError."""
    text = re.sub(r"[‐-―−]", "-", text)   # 2020-21 notices write dates with Unicode hyphens
    flat = re.sub(r"\s+", "", text)                      # and some drop or scatter spaces
    lm = re.search(r"AllIndiatransmissionLoss\(in%\):?(\d+(?:\.\d+)?)", flat, re.I)
    if not lm:
        if re.search(r"slabrateforPoClosses|PoCLossSlab", flat, re.I):
            return None
        raise ValueError("no 'All India transmission Loss (in %)' figure")
    pm = re.search(r"fortheperiod(?:from)?" + DATE + r"(?:to|-|till)" + DATE, flat, re.I)
    if not pm:
        raise ValueError("no 'for the period from … to …' sentence")
    g = [int(x) for x in pm.groups()]
    start, end = dt.date(g[2], g[1], g[0]), dt.date(g[5], g[4], g[3])
    if end < start or (end - start).days > 31:
        raise ValueError(f"implausible period {start} to {end}")
    rev = re.search(r"RevisionNo\.?:?(\d+)", flat, re.I)
    return Loss(start, end, Decimal(lm.group(1)), int(rev.group(1)) if rev else 0)


def pdf_text(data: bytes) -> str:
    import pdfplumber                          # imported here so the parser and its tests need no PDF library
    if not data.startswith(b"%PDF"):
        raise ValueError("not a PDF")
    with pdfplumber.open(io.BytesIO(data)) as pdf:
        text = "\n".join((p.extract_text() or "") for p in pdf.pages[:MAX_PAGES])
    if not text.strip():
        raise ValueError("no text in the PDF (a scanned image)")
    return text


# ---------------------------------------------------------------------------------------------------------------
# Grid-India
# ---------------------------------------------------------------------------------------------------------------

@dataclass
class Listed:
    grid_india_id: int
    title: str
    notice_date: dt.date | None
    file_path: str


def _fetch(req: urllib.request.Request, what: str, timeout: int) -> bytes:
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                data = r.read(MAX_BYTES + 1)
            if len(data) > MAX_BYTES:
                raise ValueError("larger than 40 MB")
            return data
        except OSError as e:
            if attempt == 2 or (isinstance(e, urllib.error.HTTPError) and e.code < 500):
                raise
            log.warning("%s: %s; retrying", what, e)
            time.sleep(5 * (attempt + 1))
    raise AssertionError


def _post(path: str, body: dict) -> dict:
    req = urllib.request.Request(f"{API}/{path}", data=json.dumps(body).encode(), headers=UA, method="POST")
    return json.loads(_fetch(req, f"Grid-India API {path}", 60))


def financial_years(today: dt.date, everything: bool) -> list[str]:
    if everything:
        listed = [r["PeriodYear"] for r in _post("file/get-period", {"_source": "GRDW", "_fileType": FILE_TYPE}).get("retData") or []]
        return [y for y in listed if re.match(r"\d{4}-", y) and int(y[:4]) >= FIRST_YEAR]
    return current_years(today)


def current_years(today: dt.date) -> list[str]:
    start = today.year if today.month >= 4 else today.year - 1
    return [f"{y}-{(y + 1) % 100:02d}" for y in (start, start - 1)]


def list_year(fy: str) -> list[Listed]:
    rows = _post("file", {"_source": "GRDW", "_type": FILE_TYPE, "_fileDate": fy, "_month": "00"}).get("retData") or []
    out = []
    for r in rows:
        try:
            nd = dt.date.fromisoformat(r["Field2"]) if r.get("Field2") else None
        except ValueError:
            nd = None
        out.append(Listed(int(r["Id"]), str(r.get("Title_") or "").strip(), nd, str(r["FilePath"]).lstrip("/")))
    return out


def download(path: str) -> bytes:
    # Grid-India's paths come already encoded where needed ('…%20(1)_315.pdf'): keep '%' as it is
    url = CDN + urllib.request.quote(path, safe="/%()_-.~")
    return _fetch(urllib.request.Request(url, headers={"User-Agent": UA["User-Agent"]}), f"download {path}", 120)


def is_week(start: dt.date, end: dt.date) -> bool:
    return start.isoweekday() == 1 and (end - start).days == 6


def title_period(title: str) -> tuple[dt.date, dt.date] | None:
    """The week a title like '20261412-2012' (year, then DDMM-DDMM) names, if it names a Monday-Sunday week."""
    m = re.match(r"(\d{4})(\d\d)(\d\d)[-_](\d\d)(\d\d)", re.sub(r"\s", "", title))
    if not m:
        return None
    y, d1, m1, d2, m2 = map(int, m.groups())
    try:
        start, end = dt.date(y, m1, d1), dt.date(y + (m2 < m1), m2, d2)
    except ValueError:
        return None
    return (start, end) if is_week(start, end) else None


def settle_period(f: Listed, x: Loss) -> Loss:
    """Grid-India sometimes misprints the period ('22-08-2021 to 29-08-2021', 8 days): when the text doesn't give a
    Monday-Sunday week and the title does, take the title's."""
    t = title_period(f.title)
    if not is_week(x.from_date, x.to_date) and t:
        log.warning("%s: the notice says %s to %s; using the title's week %s to %s", f.title, x.from_date, x.to_date, *t)
        return Loss(t[0], t[1], x.loss_pct, x.revision)
    return x


def pick(found: list[tuple[Listed, Loss]]) -> dict[tuple[dt.date, dt.date], Loss]:
    """One loss per week. A notice whose title names the same week as its text beats one whose doesn't (Grid-India
    has filed notices under the wrong title: a July 2022 notice as April 2021, 7-13 March as 14-20 March); then the
    highest revision; then the latest notice."""
    best: dict[tuple[dt.date, dt.date], tuple[tuple, Loss]] = {}
    for f, x in found:
        k = (x.from_date, x.to_date)
        t = title_period(f.title)
        rank = (t is None or t == k, x.revision, f.notice_date or dt.date.min, f.grid_india_id)
        if k not in best or rank > best[k][0]:
            best[k] = (rank, x)
    return {k: v[1] for k, v in sorted(best.items())}


# a well-formed week replaces any stored row that overlaps it (a misprinted period stored earlier)
CLEAR_OVERLAP = """
DELETE FROM ctu_transmission_loss
 WHERE from_date <= %(to)s AND to_date >= %(from)s AND (from_date, to_date) <> (%(from)s, %(to)s)
RETURNING from_date, to_date
"""

UPSERT = """
INSERT INTO ctu_transmission_loss AS t (from_date, to_date, loss_pct) VALUES (%s, %s, %s)
ON CONFLICT (from_date, to_date) DO UPDATE SET loss_pct = EXCLUDED.loss_pct
 WHERE t.loss_pct IS DISTINCT FROM EXCLUDED.loss_pct
RETURNING (xmax = 0) AS inserted
"""


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--all", action="store_true", help="every notice since Nov 2020")
    p.add_argument("--dry-run", action="store_true", help="read and print; write nothing")
    a = p.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

    conn = None
    since: dt.date | None = None
    everything = a.all
    if not a.dry_run:
        import psycopg
        url = os.environ.get("TARGET_DATABASE_URL")
        if not url:
            log.error("TARGET_DATABASE_URL is not set")
            return 1
        conn = psycopg.connect(url)
        latest = conn.execute("SELECT max(from_date) FROM ctu_transmission_loss").fetchone()[0]
        if latest is None:
            everything = True                   # empty table: load the whole history
        elif not a.all:
            since = latest - LOOKBACK

    listed = [f for fy in financial_years(dt.date.today(), everything) for f in list_year(fy)]
    if not listed:
        log.error("Grid-India listed no notices; the API may have changed")
        return 1
    todo = [f for f in listed if since is None or f.notice_date is None or f.notice_date >= since]
    log.info("Grid-India lists %d notices; reading %d%s", len(listed), len(todo), f" listed from {since}" if since else "")

    found: list[tuple[Listed, Loss]] = []
    failed: list[Listed] = []
    skipped = 0
    for f in todo:
        try:
            x = parse_notice(pdf_text(download(f.file_path)))
        except Exception as e:                  # one bad notice must not stop the rest
            log.error("%s (Grid-India id %d, %s): %s", f.title, f.grid_india_id, f.file_path, e)
            failed.append(f)
            continue
        if x is None:
            skipped += 1
            continue
        x = settle_period(f, x)
        found.append((f, x))
        log.info("%-14s %s to %s  %s%%%s", f.title, x.from_date, x.to_date, x.loss_pct,
                 f"  revision {x.revision}" if x.revision else "")

    weeks = pick(found)
    newest = max(todo, key=lambda f: (f.notice_date or dt.date.min, f.grid_india_id), default=None)
    status = 1 if newest in failed else 0
    if conn is None:
        log.info("dry run: %d weeks, %d unreadable, %d pre-2020 slab notices skipped; nothing written",
                 len(weeks), len(failed), skipped)
        return status

    inserted = updated = 0
    with conn, conn.transaction():
        for (start, end), x in weeks.items():
            if is_week(start, end):
                for old in conn.execute(CLEAR_OVERLAP, {"from": start, "to": end}).fetchall():
                    log.info("removed %s to %s: overlaps the week %s to %s", *old, start, end)
            row = conn.execute(UPSERT, (start, end, x.loss_pct)).fetchone()
            if row:
                inserted += row[0]
                updated += not row[0]
                if not row[0]:
                    log.info("changed: %s to %s is now %s%%", start, end, x.loss_pct)
    log.info("%d weeks read: %d new, %d changed, %d unchanged; %d notices unreadable",
             len(weeks), inserted, updated, len(weeks) - inserted - updated, len(failed))
    return status


if __name__ == "__main__":
    sys.exit(main())
