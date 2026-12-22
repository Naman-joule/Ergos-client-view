"""One question, end to end, as a stream of events for the SSE response.

Events (type -> data):
  conversation  {conversation_id}
  status        {stage}                       routing | writing_sql | running | summarising
  answer        {text, kind}                  help / out_of_scope / clarification: no query ran
  result        {columns, rows, chart, assumptions, sql, row_count, cached}
  summary       {text}                        streamed chunks
  error         {message}
  done          {message_id, usage, latency_ms}
"""
from __future__ import annotations

import datetime as dt
import hashlib
import json
import logging
import re
import time
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import Any, Callable
from zoneinfo import ZoneInfo

import anthropic

from . import prompts, virtual
from .auth import Principal
from .catalog import Catalog
from .db import Database, QueryError, Store
from .llm import Claude, LLMError, SqlConversation, json_safe
from .models import SqlPlan
from .settings import Settings
from .validate import ValidationError, validate
from .web import WebApp

log = logging.getLogger("nl_service")
BILL_SAVINGS = "nl.v_bill_savings"
IST = ZoneInfo("Asia/Kolkata")


def today_ist() -> dt.date:
    return dt.datetime.now(IST).date()


@dataclass
class Deps:
    settings: Settings
    catalog: Catalog
    claude: Claude
    db: Database
    store: Store
    today: Callable[[], dt.date] = today_ist
    web: WebApp | None = None            # for virtual views; None hides them (app.py drops them from the catalogue)


@dataclass
class Turn:
    """What gets saved for the turn, filled in as the pipeline runs."""
    intent: str | None = None
    standalone_q: str | None = None
    sql: str | None = None
    chart: dict | None = None
    assumptions: list | None = None
    row_count: int | None = None
    summary: str | None = None
    error: str | None = None
    usage: list[dict] = field(default_factory=list)
    result: dict | None = None           # snapshot kept with the message (snapshot())
    virtual: dict | None = None          # set when the query read app-computed rows: never cached, can't be re-run


SNAPSHOT_ROWS = 1000


def snapshot(columns: list[str], rows: list[list]) -> dict:
    """The result as saved with the message: enough to redraw the answer when the conversation is reopened."""
    return {"columns": columns, "rows": rows[:SNAPSHOT_ROWS], "truncated": len(rows) > SNAPSHOT_ROWS}


def _normalise(q: str) -> str:
    return re.sub(r"\s+", " ", q.strip().lower()).rstrip("?.! ")


def cache_key(p: Principal, catalog: Catalog, today: dt.date, question: str) -> str:
    # The date is part of the key: SQL for "yesterday" holds literal dates and is only valid today.
    raw = json.dumps([p.user_id, sorted(p.permissions), list(p.plant_ids), catalog.fingerprint,
                      today.isoformat(), _normalise(question)])
    return hashlib.sha256(raw.encode()).hexdigest()


def _event(event_type: str, /, **data: Any) -> dict:
    return {"event": event_type, "data": data}


_YM = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")


async def _with_virtual(deps: Deps, p: Principal, plan: SqlPlan, sql: str, views: frozenset[str], turn: Turn) -> str:
    """The SQL to run: `sql` itself, or, when it reads a virtual view, `sql` over that view's rows fetched from the
    web app (virtual.py). Today the only virtual view is nl.v_bill_savings."""
    used = views & deps.catalog.virtual_names()
    if not used:
        return sql
    if used != {BILL_SAVINGS} or deps.web is None:
        raise QueryError(f"{', '.join(sorted(used))} is not available")
    req = plan.bill_savings
    if req is None:
        raise ValidationError("nl.v_bill_savings needs bill_savings: the plants (or null) and from_month/to_month")
    if not (_YM.match(req.from_month) and _YM.match(req.to_month)) or req.from_month > req.to_month:
        raise ValidationError("bill_savings months must be YYYY-MM with from_month <= to_month")
    rows, unknown = await deps.web.bill_savings(p.user_id, list(p.plant_ids), req.plants, req.from_month, req.to_month)
    if unknown:
        raise ValidationError(f"bill_savings plants not found: {', '.join(unknown)}; use names exactly as listed")
    turn.virtual = {"bill_savings": req.model_dump()}
    view = next(v for v in deps.catalog.views if v.name == BILL_SAVINGS)
    cte = virtual.values_cte(BILL_SAVINGS, [(c, t) for c, t, _ in view.columns], rows)
    return virtual.inline(sql, {BILL_SAVINGS: cte})


async def _plan_and_run(deps: Deps, p: Principal, conv: SqlConversation, turn: Turn,
                        allowed: frozenset[str]) -> tuple[SqlPlan | None, Any]:
    """Write SQL, validate, run. One repair turn (validation or database error), then give up."""
    s, catalog = deps.settings, deps.catalog
    plan, usage = await deps.claude.write_sql(conv, p.permissions)
    turn.usage.append(usage)
    for attempt in range(2):
        if plan.sql is None:
            return plan, None
        try:
            q = validate(plan.sql, allowed, catalog.extra_functions, s.max_rows)
            run_sql = await _with_virtual(deps, p, plan, q.sql, q.views, turn)
            result = await deps.db.run_nl_query(
                user_id=p.user_id, plant_ids=list(p.plant_ids), sql=run_sql, meter_shift=s.meter_shift,
                timeout_ms=s.statement_timeout_ms, max_plan_cost=s.max_plan_cost)
            turn.sql = q.sql
            return plan, result
        except (ValidationError, QueryError) as e:
            if attempt == 1:
                turn.sql = plan.sql
                raise
            log.info("repairing SQL for user %s: %s", p.user_id, e)
            conv.messages.append({"role": "user", "content": prompts.repair_user(str(e))})
            plan, usage = await deps.claude.write_sql(conv, p.permissions, effort="medium")
            # Saved with the turn: repeated reasons show what to fix in the prompt or catalogue.
            usage["repair_reason"] = str(e)[:500]
            turn.usage.append(usage)
    raise AssertionError("unreachable")


async def answer(deps: Deps, p: Principal, question: str, conversation_id: int | None) -> AsyncIterator[dict]:
    started = time.monotonic()
    s, catalog, store = deps.settings, deps.catalog, deps.store
    today = deps.today()
    turn = Turn()
    conv_id, rolling = await store.conversation(p.user_id, conversation_id, question,
                                                {"plants": list(p.plant_ids)})
    yield _event("conversation", conversation_id=conv_id)

    try:
        recent = await store.recent_turns(p.user_id, conv_id, 2)
        prefs = await store.preferences(p.user_id)
        memory = prompts.memory_block(rolling, prefs, recent)

        yield _event("status", stage="routing")
        route, usage = await deps.claude.route(p.permissions, today, memory, question)
        turn.usage.append(usage)
        turn.intent, turn.standalone_q = route.intent, route.standalone_question

        if route.intent != "data":
            turn.summary = route.reply or "I can only answer questions about your plants' energy data."
            yield _event("answer", text=turn.summary, kind=route.intent)
        else:
            allowed = catalog.allowed_view_names(p.permissions)
            key = cache_key(p, catalog, today, route.standalone_question)
            cached = await store.cache_get(key, p.user_id)
            plan_chart: dict | None
            assumptions: list[str] = []
            if cached:
                q = validate(cached[0], allowed, catalog.extra_functions, s.max_rows)   # re-check: perms may change
                yield _event("status", stage="running")
                result = await deps.db.run_nl_query(
                    user_id=p.user_id, plant_ids=list(p.plant_ids), sql=q.sql, meter_shift=s.meter_shift,
                    timeout_ms=s.statement_timeout_ms, max_plan_cost=s.max_plan_cost)
                turn.sql, plan_chart = q.sql, cached[1]
            else:
                examples = await store.examples(route.standalone_question, allowed)
                # the SQL writer builds on the last turn only if that turn ran a query (not a clarification)
                previous = recent[-1] if (route.uses_previous_turn and recent and recent[-1]["sql"]) else None
                plants = await deps.db.plant_names(user_id=p.user_id, plant_ids=list(p.plant_ids),
                                                   meter_shift=s.meter_shift, timeout_ms=s.statement_timeout_ms)
                conv = SqlConversation([{"role": "user", "content": prompts.sql_user(
                    today, route.standalone_question, examples, previous, prefs, plants)}])
                yield _event("status", stage="writing_sql")
                plan, result = await _plan_and_run(deps, p, conv, turn, allowed)
                if result is None:
                    turn.intent = "clarification"
                    turn.summary = plan.clarification or "I couldn't answer that from the available data."
                    yield _event("answer", text=turn.summary, kind="clarification")
                    plan_chart = None
                else:
                    plan_chart, assumptions = plan.chart.model_dump(), plan.assumptions
                    if turn.virtual is None:   # app-computed rows: fetch fresh each time, never from the cache
                        await store.cache_put(key, p.user_id, turn.sql, plan_chart)

            if result is not None:
                turn.chart, turn.assumptions, turn.row_count = plan_chart, assumptions, len(result.rows)
                safe_rows = [[json_safe(v) for v in r] for r in result.rows]
                turn.result = snapshot(result.columns, safe_rows)
                yield _event("result", columns=result.columns, rows=safe_rows,
                             chart=plan_chart, assumptions=assumptions, sql=turn.sql,
                             row_count=len(result.rows), cached=bool(cached))
                yield _event("status", stage="summarising")
                parts: list[str] = []
                async for chunk in deps.claude.summarise(route.standalone_question, assumptions,
                                                         result.columns, result.rows, turn.usage):
                    parts.append(chunk)
                    yield _event("summary", text=chunk)
                turn.summary = "".join(parts)

    except ValidationError as e:
        turn.error = f"unsafe or invalid SQL: {e}"
        yield _event("error", message="I couldn't write a safe query for that. Try rephrasing or narrowing it.")
    except QueryError as e:
        turn.error = str(e)
        yield _event("error", message=f"The query failed: {e}")
    except (LLMError, anthropic.APIError) as e:
        turn.error = f"llm: {e}"
        log.warning("LLM failure for user %s: %s", p.user_id, e)
        yield _event("error", message="The AI service is unavailable right now. Please try again.")
    except Exception:  # noqa: BLE001 - always record the turn and end the stream cleanly
        log.exception("pipeline failure for user %s", p.user_id)
        turn.error = "internal error"
        yield _event("error", message="Something went wrong. Please try again.")

    latency_ms = int((time.monotonic() - started) * 1000)
    message_id = await store.add_message(
        conversation_id=conv_id, user_id=p.user_id, question=question, standalone_q=turn.standalone_q,
        intent=turn.intent, sql=turn.sql, chart=turn.chart, assumptions=turn.assumptions,
        row_count=turn.row_count, summary=turn.summary, error=turn.error, usage=turn.usage,
        latency_ms=latency_ms, result=turn.result)
    log.info("turn user=%s conv=%s intent=%s rows=%s ms=%s usage=%s", p.user_id, conv_id, turn.intent,
             turn.row_count, latency_ms, turn.usage)
    yield _event("done", message_id=message_id, usage=turn.usage, latency_ms=latency_ms)


async def rerun(deps: Deps, p: Principal, message_id: int) -> dict | None:
    """Run a saved answer's SQL again (no model call), for answers saved without a result snapshot.
    The SQL is validated again against the user's current permissions. None if the message isn't theirs."""
    s = deps.settings
    m = await deps.store.message(p.user_id, message_id)
    if not m or not m["sql"]:
        return None
    q = validate(m["sql"], deps.catalog.allowed_view_names(p.permissions), deps.catalog.extra_functions, s.max_rows)
    if q.views & deps.catalog.virtual_names():
        raise QueryError("this answer used the app's savings figures; ask the question again to refresh it")
    result = await deps.db.run_nl_query(
        user_id=p.user_id, plant_ids=list(p.plant_ids), sql=q.sql, meter_shift=s.meter_shift,
        timeout_ms=s.statement_timeout_ms, max_plan_cost=s.max_plan_cost)
    rows = [[json_safe(v) for v in r] for r in result.rows]
    snap = snapshot(result.columns, rows)
    await deps.store.set_result(p.user_id, message_id, snap)
    return {"columns": result.columns, "rows": rows, "chart": m["chart"], "assumptions": m["assumptions"] or [],
            "sql": q.sql, "row_count": len(rows), "cached": True}
