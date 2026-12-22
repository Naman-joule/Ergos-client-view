"""The three Claude calls: route (Haiku), write SQL (Sonnet), summarise (Haiku, streamed).

Each call returns its token usage so the service can log cost per question and watch the
prompt-cache hit rate (cache_read_input_tokens should dominate input on warm traffic).
"""
from __future__ import annotations

import datetime as dt
import decimal
import json
import math
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import Any

import anthropic

from . import prompts, toon
from .catalog import Catalog
from .models import RouterOut, SqlPlan
from .settings import Settings

SERVER_FALLBACK_BETA = "server-side-fallback-2026-07-01"


class LLMError(RuntimeError):
    """The model returned no usable output (refusal, truncation)."""


def usage_of(step: str, response: Any) -> dict:
    u = response.usage
    return {
        "step": step,
        "model": getattr(response, "model", None),
        "input": getattr(u, "input_tokens", 0) or 0,
        "cache_read": getattr(u, "cache_read_input_tokens", 0) or 0,
        "cache_write": getattr(u, "cache_creation_input_tokens", 0) or 0,
        "output": getattr(u, "output_tokens", 0) or 0,
    }


def _parsed(response: Any, what: str):
    out = getattr(response, "parsed_output", None)
    if out is None:
        raise LLMError(f"{what}: no structured output (stop_reason={response.stop_reason})")
    return out


@dataclass
class SqlConversation:
    """The SQL writer's messages, kept so a repair turn reuses the cached prefix."""
    messages: list[dict] = field(default_factory=list)


class Claude:
    def __init__(self, settings: Settings, catalog: Catalog, client: anthropic.AsyncAnthropic | None = None):
        self.s = settings
        self.catalog = catalog
        self.client = client or anthropic.AsyncAnthropic()

    async def route(self, permissions: frozenset[str], today: dt.date, memory: str,
                    question: str) -> tuple[RouterOut, dict]:
        r = await self.client.messages.parse(
            model=self.s.router_model,
            max_tokens=2048,
            system=prompts.router_system(self.catalog, permissions),
            messages=[{"role": "user", "content": prompts.router_user(today, memory, question)}],
            output_format=RouterOut,
            output_config={"effort": "low"},
        )
        return _parsed(r, "router"), usage_of("router", r)

    async def write_sql(self, conv: SqlConversation, permissions: frozenset[str],
                        effort: str = "low") -> tuple[SqlPlan, dict]:
        r = await self.client.beta.messages.parse(
            model=self.s.sql_model,
            max_tokens=8000,
            system=prompts.sql_system(self.catalog, permissions),
            messages=conv.messages,
            output_format=SqlPlan,
            output_config={"effort": effort},
            betas=[SERVER_FALLBACK_BETA],
            fallbacks="default",       # if Sonnet declines, the API reruns on its default fallback model
        )
        plan = _parsed(r, "sql writer")
        # Keep the reply so a repair turn can follow it (append-only history keeps the cache warm).
        conv.messages.append({"role": "assistant", "content": plan.model_dump_json()})
        return plan, usage_of("sql" if effort == "low" else "sql_repair", r)

    async def summarise(self, question: str, assumptions: list[str], columns: list[str],
                        rows: list[tuple], usage_sink: list[dict]) -> AsyncIterator[str]:
        """Stream the summary text; appends the call's usage to usage_sink when done."""
        stats, sample, truncated = result_digest(columns, rows, self.s.max_rows)
        async with self.client.messages.stream(
            model=self.s.summary_model,
            max_tokens=1024,
            system=prompts.summary_system(),
            messages=[{"role": "user", "content": prompts.summary_user(
                question, assumptions, stats, sample, len(rows), truncated)}],
            # A short plain-text summary needs no reasoning: thinking off (allowed on Haiku 5.5 at
            # effort high or below) cut ~500 thinking tokens and their latency per answer.
            thinking={"type": "disabled"},
            output_config={"effort": "low"},
        ) as stream:
            async for text in stream.text_stream:
                yield text
            final = await stream.get_final_message()
        usage_sink.append(usage_of("summary", final))


SAMPLE_ROWS = 20


def _number(v: Any) -> float | None:
    if isinstance(v, bool) or v is None:
        return None
    if isinstance(v, (int, float, decimal.Decimal)):
        f = float(v)
        return None if math.isnan(f) or math.isinf(f) else f
    return None


def result_digest(columns: list[str], rows: list[tuple], max_rows: int) -> tuple[str, str, bool]:
    """Stats per numeric column + a small sample, both TOON. Raw result sets never go to the model."""
    stats = []
    for i, col in enumerate(columns):
        nums = [n for n in (_number(r[i]) for r in rows) if n is not None]
        if nums and len(nums) >= len(rows) / 2:
            stats.append({"column": col, "count": len(nums), "min": min(nums), "max": max(nums),
                          "sum": sum(nums), "avg": sum(nums) / len(nums)})
    stats_text = toon.table("stats", stats, ["column", "count", "min", "max", "sum", "avg"]) if stats else ""
    sample = [dict(zip(columns, r)) for r in rows[:SAMPLE_ROWS]]
    sample_name = "rows" if len(rows) <= SAMPLE_ROWS else f"first_{SAMPLE_ROWS}_rows"
    return stats_text, toon.table(sample_name, sample, columns), len(rows) >= max_rows


def json_safe(v: Any) -> Any:
    """Row values for the API response (Decimal and dates are not JSON)."""
    if isinstance(v, decimal.Decimal):
        f = float(v)
        return None if math.isnan(f) or math.isinf(f) else f
    if isinstance(v, float) and (math.isnan(v) or math.isinf(v)):
        return None
    if isinstance(v, (dt.date, dt.datetime, dt.time)):
        return v.isoformat()
    if isinstance(v, (dict, list)):
        return json.loads(json.dumps(v, default=str))
    return v
