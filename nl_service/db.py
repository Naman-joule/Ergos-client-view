"""Database access: running model SQL as the locked-down reader, and the service's own tables.

Two kinds of work share one pool, logged in as nl_service:
  * run_nl_query: one read-only transaction that sets the user, scope and timeout with set_config
    (allowed for nl_service), then SET LOCAL ROLE ergos_nl_reader before touching model SQL. From
    that point the transaction cannot call set_config, read public tables, or write anything.
  * Store: conversations, messages, memory, examples, cache in schema nl_app. Every method takes the
    user id and filters by it, because these tables have no RLS of their own.
"""
from __future__ import annotations

import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any

import psycopg
from psycopg import errors as pgerr
from psycopg_pool import AsyncConnectionPool


class QueryError(RuntimeError):
    """Model SQL failed in the database. The message is short and safe to send back to the model."""


@dataclass(frozen=True)
class QueryResult:
    columns: list[str]
    rows: list[tuple]
    plan_cost: float


def plant_array(plant_ids: list[int] | None) -> str:
    """'{1,2}' for app.nl_plant_ids, or '' for no narrowing (RLS still limits rows)."""
    if not plant_ids:
        return ""
    return "{" + ",".join(str(int(p)) for p in plant_ids) + "}"


class Database:
    def __init__(self, url: str, max_size: int = 5):
        self.pool = AsyncConnectionPool(url, min_size=1, max_size=max_size, open=False,
                                        kwargs={"autocommit": True, "application_name": "nl_service"})

    async def open(self) -> None:
        await self.pool.open(wait=True, timeout=30)

    async def close(self) -> None:
        await self.pool.close()

    async def ping(self) -> bool:
        async with self.pool.connection() as conn:
            await conn.execute("SELECT 1")
        return True

    @asynccontextmanager
    async def _as_reader(self, user_id: int, plant_ids: list[int] | None, meter_shift: str,
                         timeout_ms: int) -> AsyncIterator[psycopg.AsyncCursor]:
        """A read-only transaction running as ergos_nl_reader for this user and plant scope."""
        async with self.pool.connection() as conn:
            try:
                async with conn.transaction():
                    async with conn.cursor() as cur:
                        await cur.execute("SET TRANSACTION READ ONLY")
                        await cur.execute(
                            "SELECT set_config('app.user_id', %s, true), set_config('app.nl_plant_ids', %s, true),"
                            " set_config('app.meter_shift', %s, true), set_config('statement_timeout', %s, true)",
                            (str(int(user_id)), plant_array(plant_ids), meter_shift, f"{int(timeout_ms)}ms"),
                        )
                        await cur.execute("SET LOCAL ROLE ergos_nl_reader")
                        yield cur
            except pgerr.QueryCanceled:
                raise QueryError(f"query exceeded {timeout_ms // 1000}s; aggregate more or narrow the date range") from None
            except pgerr.InsufficientPrivilege as e:
                raise QueryError(f"permission denied: {e.diag.message_primary}") from None
            except psycopg.Error as e:
                msg = (e.diag.message_primary if getattr(e, "diag", None) else None) or str(e).splitlines()[0]
                raise QueryError(f"database error: {msg}") from None

    async def run_nl_query(self, *, user_id: int, plant_ids: list[int] | None, sql: str,
                           meter_shift: str, timeout_ms: int, max_plan_cost: float) -> QueryResult:
        async with self._as_reader(user_id, plant_ids, meter_shift, timeout_ms) as cur:
            # Model SQL is sent without parameters, so a % inside it is passed through as-is.
            await cur.execute("EXPLAIN (FORMAT JSON) " + sql)
            plan = (await cur.fetchone())[0]
            cost = float(plan[0]["Plan"]["Total Cost"])
            if cost > max_plan_cost:
                raise QueryError(
                    f"query is too expensive (planner cost {cost:.0f} > {max_plan_cost:.0f}); "
                    "aggregate in a daily view or narrow the date range")
            await cur.execute(sql)
            columns = [d.name for d in cur.description or []]
            rows = await cur.fetchall()
            return QueryResult(columns, rows, cost)

    async def plant_names(self, *, user_id: int, plant_ids: list[int] | None, meter_shift: str,
                          timeout_ms: int) -> list[str]:
        """Exact names of the plants this user can see in the current scope (for the prompt)."""
        async with self._as_reader(user_id, plant_ids, meter_shift, timeout_ms) as cur:
            await cur.execute("SELECT plant_name FROM nl.v_plant ORDER BY plant_name")
            return [r[0] for r in await cur.fetchall()]


class Store:
    """nl_app tables. All reads and writes are scoped by user_id in SQL."""

    def __init__(self, db: Database):
        self.pool = db.pool
        self._has_result: bool | None = None     # nl_app.message.result exists (migration 030)

    async def has_result_column(self) -> bool:
        if self._has_result is None:
            row = await self._one(
                "SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'nl_app'"
                " AND table_name = 'message' AND column_name = 'result')", ())
            self._has_result = bool(row[0])
        return self._has_result

    async def _one(self, sql: str, params: tuple) -> Any:
        async with self.pool.connection() as conn:
            cur = await conn.execute(sql, params)
            return await cur.fetchone()

    async def _all(self, sql: str, params: tuple) -> list:
        async with self.pool.connection() as conn:
            cur = await conn.execute(sql, params)
            return await cur.fetchall()

    async def conversation(self, user_id: int, conversation_id: int | None, title: str,
                           scope: dict) -> tuple[int, str | None]:
        """(id, rolling_summary) of the user's conversation, creating one if needed."""
        if conversation_id is not None:
            row = await self._one("SELECT id, rolling_summary FROM nl_app.conversation WHERE id = %s AND user_id = %s",
                                  (conversation_id, user_id))
            if row:
                return row[0], row[1]
        row = await self._one(
            "INSERT INTO nl_app.conversation (user_id, title, scope) VALUES (%s, %s, %s) RETURNING id",
            (user_id, title[:120], json.dumps(scope)))
        return row[0], None

    async def recent_turns(self, user_id: int, conversation_id: int, n: int = 3) -> list[dict]:
        """The last n turns of every kind, oldest first. Clarifying questions and help replies are
        included: a reply such as "yes" or "A65" answers the assistant's last message, which is not
        necessarily the last query that ran. `sql` is set only for turns that answered with data."""
        rows = await self._all(
            "SELECT coalesce(standalone_q, question), CASE WHEN error IS NULL THEN intent END, left(summary, 300),"
            " CASE WHEN intent = 'data' AND error IS NULL THEN sql END, row_count FROM nl_app.message"
            " WHERE conversation_id = %s AND user_id = %s"
            " ORDER BY id DESC LIMIT %s", (conversation_id, user_id, n))
        return [{"question": q, "intent": i if i else "failed", "answer": a, "sql": s, "row_count": c}
                for q, i, a, s, c in reversed(rows)]

    async def preferences(self, user_id: int) -> list[dict]:
        rows = await self._all("SELECT key, value FROM nl_app.user_memory WHERE user_id = %s ORDER BY key", (user_id,))
        return [{"key": k, "value": v} for k, v in rows]

    async def examples(self, question: str, allowed_views: frozenset[str], k: int = 3) -> list[dict]:
        rows = await self._all(
            "SELECT question, sql FROM nl_app.golden_query WHERE views <@ %s::text[]"
            " ORDER BY nl_app.similarity(question, %s) DESC, id LIMIT %s",
            (sorted(allowed_views), question, k))
        return [{"question": q, "sql": s} for q, s in rows]

    async def add_message(self, *, conversation_id: int, user_id: int, question: str, standalone_q: str | None,
                          intent: str | None, sql: str | None, chart: dict | None, assumptions: list | None,
                          row_count: int | None, summary: str | None, error: str | None, usage: list[dict],
                          latency_ms: int, result: dict | None = None) -> int:
        cols = ["conversation_id", "user_id", "question", "standalone_q", "intent", "sql", "chart", "assumptions",
                "row_count", "summary", "error", "usage", "latency_ms"]
        vals = [conversation_id, user_id, question, standalone_q, intent, sql,
                json.dumps(chart) if chart is not None else None,
                json.dumps(assumptions) if assumptions is not None else None,
                row_count, summary, error, json.dumps(usage), latency_ms]
        if result is not None and await self.has_result_column():
            cols.append("result")
            vals.append(json.dumps(result))
        row = await self._one(
            f"INSERT INTO nl_app.message ({', '.join(cols)}) VALUES ({', '.join(['%s'] * len(cols))}) RETURNING id",
            tuple(vals))
        async with self.pool.connection() as conn:
            await conn.execute("UPDATE nl_app.conversation SET updated_at = now() WHERE id = %s AND user_id = %s",
                               (conversation_id, user_id))
        return row[0]

    async def message(self, user_id: int, message_id: int) -> dict | None:
        """One of the user's messages: what a re-run needs."""
        row = await self._one("SELECT sql, chart, assumptions FROM nl_app.message WHERE id = %s AND user_id = %s",
                              (message_id, user_id))
        return {"sql": row[0], "chart": row[1], "assumptions": row[2]} if row else None

    async def set_result(self, user_id: int, message_id: int, result: dict) -> None:
        if await self.has_result_column():
            async with self.pool.connection() as conn:
                await conn.execute("UPDATE nl_app.message SET result = %s WHERE id = %s AND user_id = %s",
                                   (json.dumps(result), message_id, user_id))

    async def set_feedback(self, user_id: int, message_id: int, value: int) -> bool:
        async with self.pool.connection() as conn:
            cur = await conn.execute("UPDATE nl_app.message SET feedback = %s WHERE id = %s AND user_id = %s",
                                     (value, message_id, user_id))
            return cur.rowcount == 1

    async def cache_get(self, key: str, user_id: int) -> tuple[str, dict | None] | None:
        row = await self._one(
            "SELECT sql, chart FROM nl_app.query_cache WHERE key_hash = %s AND user_id = %s"
            " AND created_at > now() - interval '7 days'", (key, user_id))
        return (row[0], row[1]) if row else None

    async def cache_put(self, key: str, user_id: int, sql: str, chart: dict | None) -> None:
        async with self.pool.connection() as conn:
            await conn.execute(
                "INSERT INTO nl_app.query_cache (key_hash, user_id, sql, chart) VALUES (%s, %s, %s, %s)"
                " ON CONFLICT (key_hash) DO UPDATE SET sql = EXCLUDED.sql, chart = EXCLUDED.chart, created_at = now()",
                (key, user_id, sql, json.dumps(chart) if chart is not None else None))

    async def conversations(self, user_id: int, limit: int = 30) -> list[dict]:
        rows = await self._all(
            "SELECT id, title, updated_at FROM nl_app.conversation WHERE user_id = %s"
            " ORDER BY updated_at DESC LIMIT %s", (user_id, limit))
        return [{"id": i, "title": t, "updated_at": u.isoformat()} for i, t, u in rows]

    async def messages(self, user_id: int, conversation_id: int) -> list[dict]:
        res = "result" if await self.has_result_column() else "NULL::jsonb"
        rows = await self._all(
            "SELECT id, question, intent, sql, chart, assumptions, row_count, summary, error, feedback, "
            f"{res}, created_at FROM nl_app.message WHERE conversation_id = %s AND user_id = %s ORDER BY id",
            (conversation_id, user_id))
        keys = ["id", "question", "intent", "sql", "chart", "assumptions", "row_count", "summary", "error",
                "feedback", "result", "created_at"]
        return [{**dict(zip(keys, r)), "created_at": r[-1].isoformat()} for r in rows]
