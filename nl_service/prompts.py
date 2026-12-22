"""Prompt text and request layout.

Cache rule: everything in the `system` blocks must be byte-identical between requests with the same
permissions (no dates, ids or user data). Per-request content (date, memory, examples, question)
goes in the user message, after the last cache breakpoint.
"""
from __future__ import annotations

import datetime as dt

from . import toon
from .catalog import Catalog

CACHE = {"type": "ephemeral"}

ROUTER_RULES = """\
You route messages for "Ask Ergos", a data assistant over one client's industrial energy data in India.
Classify the latest user message:
- data: answerable by querying the data below, including follow-ups such as "now by month" or "same for RTM".
- help: how to use Ask Ergos or what data exists.
- out_of_scope: anything else.
standalone_question: rewrite the message so it is fully self-contained, using the conversation context to
resolve references ("it", "same", "that plant"). Keep the user's wording and any dates they gave.
previous_turns lists the latest turns, oldest first, each with the assistant's answer. When the last turn is a
clarification (the assistant asked something) and the message replies to it ("yes", "no", "A65", "October"),
the message answers THAT turn: rewrite that turn's question with the reply applied, never an older turn's.
uses_previous_turn: true only if it changes or refers to the last turn that returned data.
reply: for help or out_of_scope only, at most 60 words, friendly, and suggest an example question; else null.
Available data:"""

SQL_RULES = """\
You write one PostgreSQL SELECT answering an energy manager's question about their Indian industrial plants.
Rules:
- Query only the views in the schema below. They already contain only this user's plants and the plants
  selected in the app, so never filter by client or user.
- One read-only statement. No set_config, current_setting, system catalogs or functions not needed.
- All dates are IST. Resolve "today", "yesterday", "last month" etc. from the date in the user message and
  write them as literals, e.g. date >= DATE '2026-11-01' AND date < DATE '2026-12-01'.
- Prefer nl.v_meter_daily for day and month totals; use nl.v_meter_15min only for intra-day or block
  questions and always with a date filter.
- Aggregate in SQL and return at most a few hundred rows, ordered meaningfully. Round values to 2 decimals.
- Name output columns in snake_case with units, e.g. consumption_kwh, landed_cost_rs.
- The user message lists this user's plant names. When the user names a plant, match it exactly with
  plant_name = '...' (or IN (...)) using the listed spelling; never a pattern that could catch other
  plants, e.g. "Star Cement" must not also match "Star Cement Line 2". Ask if no listed plant fits.
- If the views cannot answer it, set sql to null and say what is missing in clarification. If it is
  ambiguous in a way that changes the answer and no sensible default exists, ask in clarification.
  Otherwise pick the sensible default and state it in assumptions.
- chart: line for time series, bar for comparisons across plants or categories, stacked_bar for parts of a
  whole over time, heatmap for date by block_no, kpi for a single number, table otherwise.
  x, y and series must be output column names.
- When fixing a failed query, keep the intent and change only what the error requires."""

SUMMARY_RULES = """\
You explain a query result to an energy manager in at most 80 words of plain text, no headings or lists.
Lead with the direct answer. Use only numbers present in the data or stats given; do not invent or
recompute figures beyond simple comparisons of given values. Mention notable highs, lows or trends.
Never present the stats avg of a column that is itself an average, rate, price or per-unit cost (e.g.
avg_*, *_per_kwh, *_price) as an overall figure: plants differ in volume, so it would be misleading.
Keep units from the column names. The query returned exactly the rows the question asked for (a "top"
or "highest" question returns one row by design), so do not comment on the number of rows or suggest
filters. Only if the result is empty, say so and suggest why (date range, plant)."""


def router_system(catalog: Catalog, permissions: frozenset[str]) -> list[dict]:
    views = [{"view": v.name, "about": v.description} for v in catalog.visible_views(permissions)]
    text = f"{ROUTER_RULES}\n{toon.table('views', views, ['view', 'about'])}"
    return [{"type": "text", "text": text, "cache_control": CACHE}]


def sql_system(catalog: Catalog, permissions: frozenset[str]) -> list[dict]:
    """Two cached blocks: static rules + glossary, then the user's permitted schema cards."""
    return [
        {"type": "text", "text": f"{SQL_RULES}\n\n{catalog.glossary_text()}", "cache_control": CACHE},
        {"type": "text", "text": f"Schema:\n{catalog.schema_cards(permissions)}", "cache_control": CACHE},
    ]


def summary_system() -> list[dict]:
    return [{"type": "text", "text": SUMMARY_RULES}]


def memory_block(rolling_summary: str | None, preferences: list[dict], recent: list[dict]) -> str:
    """Compact conversation memory (TOON) shared by the router and the SQL writer."""
    parts = []
    if rolling_summary:
        parts.append(f"earlier_in_conversation: {rolling_summary}")
    if preferences:
        parts.append(toon.table("user_preferences", preferences, ["key", "value"]))
    if recent:
        # the router rewrites questions, so it needs what was asked and answered, not the SQL
        parts.append(toon.table("previous_turns", recent, ["question", "intent", "answer", "row_count"]))
    return "\n".join(parts)


def router_user(today: dt.date, memory: str, question: str) -> str:
    head = f"today: {today.isoformat()} (IST)"
    return "\n".join(p for p in (head, memory, f"message: {question}") if p)


def sql_user(today: dt.date, question: str, examples: list[dict], previous: dict | None,
             preferences: list[dict], plants: list[str] | None = None) -> str:
    parts = [f"today: {today.isoformat()} (IST)"]
    if plants:
        parts.append(toon.encode({"plants": plants}))
    if examples:
        parts.append(toon.table("examples", examples, ["question", "sql"]))
    if preferences:
        parts.append(toon.table("user_preferences", preferences, ["key", "value"]))
    if previous:
        parts.append(toon.encode({"previous_turn": {"question": previous["question"], "sql": previous["sql"]}}))
    parts.append(f"question: {question}")
    return "\n".join(parts)


def repair_user(error: str) -> str:
    return f"That query failed: {error}\nReturn a corrected plan."


def summary_user(question: str, assumptions: list[str], stats: str, sample: str, row_count: int,
                 truncated: bool) -> str:
    parts = [f"question: {question}", f"row_count: {row_count}{' (result was capped)' if truncated else ''}"]
    if assumptions:
        parts.append(toon.encode({"assumptions": assumptions}))
    if stats:
        parts.append(stats)
    parts.append(sample)
    return "\n".join(parts)
