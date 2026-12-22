"""Pipeline logic with fake Claude, database and store: no network, no database, no tokens spent."""
import asyncio
import datetime as dt
import unittest
from decimal import Decimal
from pathlib import Path

from nl_service import catalog, prompts
from nl_service.auth import Principal
from nl_service.db import QueryError, QueryResult
from nl_service.models import Chart, RouterOut, SqlPlan
from nl_service.pipeline import SNAPSHOT_ROWS, Deps, answer, cache_key, rerun, snapshot
from nl_service.validate import ValidationError
from nl_service.settings import Settings

CAT = catalog.load(Path(__file__).resolve().parents[1] / "catalog.yaml")
SETTINGS = Settings(database_url="", service_secret="x", router_model="r", sql_model="s", summary_model="m",
                    max_rows=5000, statement_timeout_ms=8000, max_plan_cost=1e6,
                    catalog_path=Path("."), meter_shift="0 minutes", rate_limit_questions=30, rate_limit_window_s=600)
TODAY = dt.date(2026, 12, 21)
USER = Principal(7, frozenset({"view_today", "view_iex", "view_nl_query"}), (3,))
CHART = Chart(type="bar", x="plant_name", y=["consumption_kwh"], series=None, title="kWh")
GOOD_SQL = "SELECT plant_name, sum(consumption_kwh) AS consumption_kwh FROM nl.v_meter_daily GROUP BY 1"


def plan(sql=GOOD_SQL, clarification=None):
    return SqlPlan(sql=sql, clarification=clarification, chart=CHART, assumptions=["last 30 days"])


def usage(step):
    return {"step": step, "model": "m", "input": 10, "cache_read": 100, "cache_write": 0, "output": 5}


class FakeClaude:
    def __init__(self, route, plans):
        self._route, self._plans = route, list(plans)
        self.sql_calls, self.efforts = [], []

    async def route(self, permissions, today, memory, question):
        self.memory = memory
        return self._route, usage("router")

    async def write_sql(self, conv, permissions, effort="low"):
        self.sql_calls.append([dict(m) for m in conv.messages])
        self.efforts.append(effort)
        p = self._plans.pop(0)
        conv.messages.append({"role": "assistant", "content": p.model_dump_json()})
        return p, usage("sql")

    async def summarise(self, question, assumptions, columns, rows, usage_sink):
        for chunk in ("Plant A ", "used most."):
            yield chunk
        usage_sink.append(usage("summary"))


class FakeDB:
    def __init__(self, outcomes):
        self.outcomes, self.calls = list(outcomes), []

    async def plant_names(self, **kw):
        return ["DEMO FILMS F1", "Star Cement", "Star Cement Line 2"]

    async def run_nl_query(self, **kw):
        self.calls.append(kw)
        o = self.outcomes.pop(0)
        if isinstance(o, Exception):
            raise o
        return o


class FakeStore:
    def __init__(self, cached=None, recent=None):
        self.saved, self.cache, self._cached, self._recent = [], {}, cached, recent or []

    async def conversation(self, user_id, conversation_id, title, scope):
        return 99, None

    async def recent_turns(self, user_id, conversation_id, n=2):
        return self._recent

    async def preferences(self, user_id):
        return [{"key": "default_plant", "value": "DEMO FILMS F1"}]

    async def examples(self, question, allowed_views, k=3):
        return [{"question": "kwh by plant", "sql": GOOD_SQL}]

    async def cache_get(self, key, user_id):
        return self._cached

    async def cache_put(self, key, user_id, sql, chart):
        self.cache[key] = sql

    async def add_message(self, **kw):
        self.saved.append(kw)
        return 1234

    messages_by_id: dict = {}
    results: dict = {}

    async def message(self, user_id, message_id):
        m = self.messages_by_id.get((user_id, message_id))
        return dict(m) if m else None

    async def set_result(self, user_id, message_id, result):
        self.results[(user_id, message_id)] = result


RESULT = QueryResult(["plant_name", "consumption_kwh"], [("Plant A", Decimal("10.5")), ("Plant B", 3.0)], 12.0)
DATA_ROUTE = RouterOut(intent="data", standalone_question="kWh by plant last 30 days?", uses_previous_turn=False, reply=None)


def run(claude, db, store, question="kwh by plant?"):
    deps = Deps(settings=SETTINGS, catalog=CAT, claude=claude, db=db, store=store, today=lambda: TODAY)

    async def collect():
        return [ev async for ev in answer(deps, USER, question, None)]
    return asyncio.run(collect())


def kinds(events):
    return [e["event"] for e in events]


class Pipeline(unittest.TestCase):
    def test_help_question_never_writes_sql(self):
        route = RouterOut(intent="help", standalone_question="what can you do", uses_previous_turn=False,
                          reply="Ask me about consumption or IEX trades.")
        claude, db, store = FakeClaude(route, []), FakeDB([]), FakeStore()
        ev = run(claude, db, store)
        self.assertEqual(kinds(ev), ["conversation", "status", "answer", "done"])
        self.assertEqual(claude.sql_calls, [])
        self.assertEqual(db.calls, [])
        self.assertEqual(store.saved[0]["intent"], "help")

    def test_data_question_full_path(self):
        claude, db, store = FakeClaude(DATA_ROUTE, [plan()]), FakeDB([RESULT]), FakeStore()
        ev = run(claude, db, store)
        self.assertEqual(kinds(ev), ["conversation", "status", "status", "result", "status",
                                     "summary", "summary", "done"])
        result = ev[3]["data"]
        self.assertEqual(result["rows"], [["Plant A", 10.5], ["Plant B", 3.0]])   # Decimal made JSON-safe
        self.assertIn("LIMIT 5000", result["sql"])                                # validated SQL is what ran
        self.assertEqual(db.calls[0]["user_id"], 7)
        self.assertEqual(db.calls[0]["plant_ids"], [3])
        saved = store.saved[0]
        self.assertEqual(saved["summary"], "Plant A used most.")
        self.assertEqual([u["step"] for u in saved["usage"]], ["router", "sql", "summary"])
        self.assertEqual(len(store.cache), 1)
        self.assertEqual(ev[-1]["data"]["message_id"], 1234)

    def test_invalid_sql_is_repaired_once(self):
        bad = plan("SELECT * FROM plant")   # raw table: rejected by the validator
        claude, db, store = FakeClaude(DATA_ROUTE, [bad, plan()]), FakeDB([RESULT]), FakeStore()
        ev = run(claude, db, store)
        self.assertIn("result", kinds(ev))
        self.assertEqual(claude.efforts, ["low", "medium"])
        repair = claude.sql_calls[1]
        self.assertEqual([m["role"] for m in repair], ["user", "assistant", "user"])   # append-only history
        self.assertIn("table plant is not allowed", repair[-1]["content"])
        self.assertEqual(len(db.calls), 1)   # the bad SQL never reached the database
        saved_usage = store.saved[0]["usage"]
        self.assertIn("table plant is not allowed", saved_usage[2]["repair_reason"])   # router, sql, repair

    def test_database_error_is_repaired_once(self):
        claude = FakeClaude(DATA_ROUTE, [plan(), plan()])
        db = FakeDB([QueryError("database error: column \"kwh\" does not exist"), RESULT])
        ev = run(claude, db, FakeStore())
        self.assertIn("result", kinds(ev))
        self.assertEqual(len(db.calls), 2)

    def test_gives_up_after_one_repair(self):
        claude = FakeClaude(DATA_ROUTE, [plan("DROP TABLE plant"), plan("SELECT set_config('a','b',true)")])
        db, store = FakeDB([]), FakeStore()
        ev = run(claude, db, store)
        self.assertEqual(kinds(ev)[-2:], ["error", "done"])
        self.assertEqual(db.calls, [])
        self.assertIn("unsafe or invalid SQL", store.saved[0]["error"])
        self.assertEqual(store.cache, {})   # failures are never cached

    def test_clarification_returns_question(self):
        claude = FakeClaude(DATA_ROUTE, [plan(sql=None, clarification="Which plant do you mean?")])
        ev = run(claude, FakeDB([]), FakeStore())
        answers = [e for e in ev if e["event"] == "answer"]
        self.assertEqual(answers[0]["data"], {"text": "Which plant do you mean?", "kind": "clarification"})

    def test_cache_hit_skips_sql_writer(self):
        claude, db = FakeClaude(DATA_ROUTE, []), FakeDB([RESULT])
        ev = run(claude, db, FakeStore(cached=(GOOD_SQL, CHART.model_dump())))
        self.assertEqual(claude.sql_calls, [])
        self.assertTrue([e for e in ev if e["event"] == "result"][0]["data"]["cached"])

    def test_cached_sql_is_revalidated(self):
        claude, db = FakeClaude(DATA_ROUTE, []), FakeDB([])
        ev = run(claude, db, FakeStore(cached=("SELECT * FROM plant", None)))
        self.assertEqual(kinds(ev)[-2:], ["error", "done"])
        self.assertEqual(db.calls, [])

    def test_follow_up_gets_previous_sql(self):
        route = RouterOut(intent="data", standalone_question="Same but by month", uses_previous_turn=True, reply=None)
        recent = [{"question": "kwh by plant", "sql": GOOD_SQL, "row_count": 2}]
        claude = FakeClaude(route, [plan()])
        run(claude, FakeDB([RESULT]), FakeStore(recent=recent))
        self.assertIn("previous_turn", claude.sql_calls[0][0]["content"])
        self.assertIn("plants[3]: DEMO FILMS F1,Star Cement,Star Cement Line 2", claude.sql_calls[0][0]["content"])
        self.assertIn("previous_turns[1]", claude.memory)

    def test_unexpected_error_still_saves_turn(self):
        class Boom(FakeClaude):
            async def route(self, *a):
                raise RuntimeError("boom")
        store = FakeStore()
        ev = run(Boom(DATA_ROUTE, []), FakeDB([]), store)
        self.assertEqual(kinds(ev), ["conversation", "status", "error", "done"])
        self.assertEqual(store.saved[0]["error"], "internal error")


class CacheKeyAndPrompts(unittest.TestCase):
    def test_cache_key_varies_by_user_scope_and_day(self):
        base = cache_key(USER, CAT, TODAY, "kWh by plant?")
        self.assertEqual(base, cache_key(USER, CAT, TODAY, "  KWH by plant  "))
        self.assertNotEqual(base, cache_key(Principal(8, USER.permissions, USER.plant_ids), CAT, TODAY, "kWh by plant?"))
        self.assertNotEqual(base, cache_key(Principal(7, USER.permissions, (4,)), CAT, TODAY, "kWh by plant?"))
        self.assertNotEqual(base, cache_key(USER, CAT, TODAY + dt.timedelta(days=1), "kWh by plant?"))

    def test_system_prompts_are_cache_stable(self):
        a = prompts.sql_system(CAT, frozenset({"view_today", "view_iex"}))
        b = prompts.sql_system(CAT, frozenset({"view_iex", "view_today"}))
        self.assertEqual(a, b)
        text = "".join(block["text"] for block in a)
        self.assertNotIn(TODAY.isoformat(), text)              # today's date never enters the cached prefix
        self.assertTrue(all(block.get("cache_control") for block in a))
        self.assertEqual(prompts.router_system(CAT, USER.permissions), prompts.router_system(CAT, USER.permissions))


if __name__ == "__main__":
    unittest.main()


class Snapshots(unittest.TestCase):
    def test_answer_saves_result_snapshot(self):
        store = FakeStore()
        run(FakeClaude(DATA_ROUTE, [plan()]), FakeDB([RESULT]), store)
        snap = store.saved[0]["result"]
        self.assertEqual(snap["columns"], ["plant_name", "consumption_kwh"])
        self.assertEqual(snap["rows"], [["Plant A", 10.5], ["Plant B", 3.0]])
        self.assertFalse(snap["truncated"])

    def test_snapshot_is_capped(self):
        snap = snapshot(["a"], [[i] for i in range(SNAPSHOT_ROWS + 5)])
        self.assertEqual(len(snap["rows"]), SNAPSHOT_ROWS)
        self.assertTrue(snap["truncated"])

    def _deps(self, db, store):
        return Deps(settings=SETTINGS, catalog=CAT, claude=None, db=db, store=store, today=lambda: TODAY)

    def test_rerun_runs_saved_sql_and_keeps_snapshot(self):
        store = FakeStore()
        store.messages_by_id = {(7, 5): {"sql": GOOD_SQL, "chart": CHART.model_dump(), "assumptions": ["x"]}}
        store.results = {}
        db = FakeDB([RESULT])
        out = asyncio.run(rerun(self._deps(db, store), USER, 5))
        self.assertEqual(out["row_count"], 2)
        self.assertEqual(db.calls[0]["plant_ids"], [3])
        self.assertIn((7, 5), store.results)

    def test_rerun_other_users_message_is_none(self):
        store = FakeStore()
        store.messages_by_id = {(8, 5): {"sql": GOOD_SQL, "chart": None, "assumptions": None}}
        self.assertIsNone(asyncio.run(rerun(self._deps(FakeDB([]), store), USER, 5)))

    def test_rerun_revalidates_against_current_permissions(self):
        store = FakeStore()
        store.messages_by_id = {(7, 6): {"sql": "SELECT savings_rs FROM nl.v_daily_savings", "chart": None, "assumptions": None}}
        with self.assertRaises(ValidationError):
            asyncio.run(rerun(self._deps(FakeDB([]), store), USER, 6))   # USER has no view_savings


class FollowUps(unittest.TestCase):
    """A reply such as "yes" answers the assistant's last message, even when that message ran no query."""
    SOLAR = {"question": "C3 solar on 3 Nov", "intent": "data", "answer": "C3 got 4,135 kWh.",
             "sql": "SELECT 1 FROM nl.v_solar_daily", "row_count": 1}
    ASKED = {"question": "savings of haldiram 65 in October", "intent": "clarification",
             "answer": "Did you mean Haldiram A65?", "sql": None, "row_count": None}

    def test_router_sees_the_clarifying_question(self):
        route = RouterOut(intent="data", standalone_question="savings of Haldiram A65 in October",
                          uses_previous_turn=True, reply=None)
        claude = FakeClaude(route, [plan()])
        run(claude, FakeDB([RESULT]), FakeStore(recent=[self.SOLAR, self.ASKED]), question="yes")
        self.assertIn("Did you mean Haldiram A65?", claude.memory)
        self.assertIn("clarification", claude.memory)
        self.assertNotIn("SELECT", claude.memory)                     # the router gets questions and answers, not SQL
        # the last turn ran no query, so the SQL writer is not handed the older solar query
        self.assertNotIn("previous_turn", claude.sql_calls[0][0]["content"])


SAVINGS_USER = Principal(7, frozenset({"view_savings", "view_nl_query"}), (3,))
SAVINGS_SQL = ("SELECT plant_name, month, basis, savings_rs FROM nl.v_bill_savings "
               "WHERE month = DATE '2026-10-01'")
A65 = {"plant_name": "Haldiram A65", "month": "2026-10-01", "oa_month": "2026-09-01", "bill_issued_month": "2026-11-01", "basis": "realised",
       "partial": False, "savings_rs": 812345.67, "percent_below_grid": 24.1, "grid_cost_rs": 3370000.0,
       "grid_energy_rs": 3300000.0, "fppa_rs": -302610.0, "electricity_duty_rs": 224804.25, "iex_cost_rs": 1700000.0,
       "css_rs": 150000.0, "iex_total_rs": 1850000.0, "solar_cost_rs": 707654.33, "solar_kwh": 166366.0,
       "settled_kwh": 600000.0}


class FakeWeb:
    def __init__(self, rows=None, unknown=None):
        self.rows, self.unknown, self.calls = rows or [], unknown or [], []

    async def bill_savings(self, user_id, plant_ids, plants, from_month, to_month):
        self.calls.append((user_id, plant_ids, plants, from_month, to_month))
        return self.rows, self.unknown


def savings_plan(sql=SAVINGS_SQL, request=True, plants=("Haldiram A65",)):
    from nl_service.models import BillSavingsRequest
    req = BillSavingsRequest(plants=list(plants), from_month="2026-10", to_month="2026-10") if request else None
    return SqlPlan(sql=sql, clarification=None, chart=Chart(type="kpi", x=None, y=["savings_rs"], series=None, title="s"),
                   assumptions=[], bill_savings=req)


def run_savings(claude, db, store, web):
    deps = Deps(settings=SETTINGS, catalog=CAT, claude=claude, db=db, store=store, today=lambda: TODAY, web=web)

    async def collect():
        return [ev async for ev in answer(deps, SAVINGS_USER, "A65 savings in October", None)]
    return asyncio.run(collect())


class BillSavings(unittest.TestCase):
    def test_rows_come_from_the_web_app_and_are_inlined(self):
        web, db, store = FakeWeb([A65]), FakeDB([RESULT]), FakeStore()
        ev = run_savings(FakeClaude(DATA_ROUTE, [savings_plan()]), db, store, web)
        self.assertIn("result", kinds(ev))
        self.assertEqual(web.calls, [(7, [3], ["Haldiram A65"], "2026-10", "2026-10")])
        ran = db.calls[0]["sql"]
        self.assertIn("_v_bill_savings", ran)
        self.assertIn("CAST('Haldiram A65' AS TEXT)", ran)
        self.assertIn("812345.67", ran)
        self.assertNotIn("nl.v_bill_savings", ran)                     # no such database view
        shown = [e for e in ev if e["event"] == "result"][0]["data"]["sql"]
        self.assertIn("nl.v_bill_savings", shown)                      # the user sees the model's query, not the values
        self.assertEqual(store.cache, {})                              # app figures are fetched fresh every time

    def test_no_rows_still_runs_typed_empty_query(self):
        db = FakeDB([RESULT])
        run_savings(FakeClaude(DATA_ROUTE, [savings_plan()]), db, FakeStore(), FakeWeb([]))
        self.assertIn("WHERE FALSE", db.calls[0]["sql"])

    def test_missing_request_is_repaired(self):
        claude, web = FakeClaude(DATA_ROUTE, [savings_plan(request=False), savings_plan()]), FakeWeb([A65])
        ev = run_savings(claude, FakeDB([RESULT]), FakeStore(), web)
        self.assertIn("result", kinds(ev))
        self.assertIn("needs bill_savings", claude.sql_calls[1][-1]["content"])
        self.assertEqual(len(web.calls), 1)

    def test_unknown_plant_is_repaired(self):
        claude = FakeClaude(DATA_ROUTE, [savings_plan(plants=("Haldiram 65",)), savings_plan()])
        web = FakeWeb([A65], unknown=["Haldiram 65"])
        ev = run_savings(claude, FakeDB([RESULT]), FakeStore(), web)
        self.assertIn("plants not found: Haldiram 65", claude.sql_calls[1][-1]["content"])
        self.assertEqual(kinds(ev)[-2:], ["error", "done"])            # the fake still reports it unknown

    def test_hidden_without_permission(self):
        self.assertNotIn("nl.v_bill_savings", CAT.allowed_view_names(USER.permissions))
        self.assertIn("nl.v_bill_savings", CAT.allowed_view_names(SAVINGS_USER.permissions))
        self.assertNotIn("nl.v_bill_savings", CAT.without_virtual().allowed_view_names(SAVINGS_USER.permissions))

    def test_rerun_refuses_app_figures(self):
        store = FakeStore()
        store.messages_by_id = {(7, 9): {"sql": SAVINGS_SQL, "chart": None, "assumptions": None}}
        deps = Deps(settings=SETTINGS, catalog=CAT, claude=None, db=FakeDB([]), store=store, today=lambda: TODAY, web=FakeWeb())
        with self.assertRaises(QueryError):
            asyncio.run(rerun(deps, SAVINGS_USER, 9))
