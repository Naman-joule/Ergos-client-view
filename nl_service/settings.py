"""Service configuration, read once from the environment (and nl_service/.env, like sync/)."""
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

_HERE = Path(__file__).resolve().parent
load_dotenv(_HERE / ".env")


def _int(name: str, default: int) -> int:
    raw = os.environ.get(name)
    return int(raw) if raw else default


@dataclass(frozen=True)
class Settings:
    # Login role used by the service; each query then drops to ergos_nl_reader with SET LOCAL ROLE.
    database_url: str
    # Shared with Next.js on Vercel: it signs the 60-second per-request JWT the service trusts.
    service_secret: str
    router_model: str
    sql_model: str
    summary_model: str
    max_rows: int
    statement_timeout_ms: int
    max_plan_cost: int
    catalog_path: Path
    # Same meaning as the web app's METER_TS_CONVENTION: 'start' (default) or 'end' of the 15-min block.
    meter_shift: str
    # Per-user limit on questions, counted over a rolling window.
    rate_limit_questions: int
    rate_limit_window_s: int
    # The web app's base URL (e.g. https://<app>.vercel.app, or http://localhost:3001 in development). Virtual
    # views (catalog `virtual: true`, e.g. nl.v_bill_savings) are computed there, by the app's own code. Empty:
    # those views are hidden from the model.
    web_url: str = ""


def load() -> Settings:
    # ANTHROPIC_API_KEY is read by anthropic.AsyncAnthropic() itself; it is not copied here.
    convention = os.environ.get("METER_TS_CONVENTION", "start").strip().lower()
    return Settings(
        database_url=os.environ.get("NL_DATABASE_URL", ""),
        service_secret=os.environ.get("NL_SERVICE_SECRET", ""),
        router_model=os.environ.get("NL_ROUTER_MODEL", "claude-haiku-5-5"),
        sql_model=os.environ.get("NL_SQL_MODEL", "claude-sonnet-5-5"),
        summary_model=os.environ.get("NL_SUMMARY_MODEL", "claude-haiku-5-5"),
        max_rows=_int("NL_MAX_ROWS", 5000),
        statement_timeout_ms=_int("NL_STATEMENT_TIMEOUT_MS", 8000),
        max_plan_cost=_int("NL_MAX_PLAN_COST", 5_000_000),
        catalog_path=Path(os.environ.get("NL_CATALOG_PATH") or _HERE / "catalog.yaml"),
        meter_shift="15 minutes" if convention == "end" else "0 minutes",
        rate_limit_questions=_int("NL_RATE_LIMIT_QUESTIONS", 30),
        rate_limit_window_s=_int("NL_RATE_LIMIT_WINDOW_S", 600),
        web_url=os.environ.get("NL_WEB_URL", "").strip().rstrip("/"),
    )
