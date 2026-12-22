"""Database integration: runs only when NL_TEST_DATABASE_URL points at a database with migrations
001-032 and db/seed/demo_seed.sql loaded, logged in as nl_service. Never point it at production.
    NL_TEST_DATABASE_URL=postgresql://nl_service:...@localhost:5432/ecv python -m unittest nl_service.tests.test_db_integration
"""
import asyncio
import os
import sys
import unittest
import uuid

from nl_service.db import Database, QueryError, Store

URL = os.environ.get("NL_TEST_DATABASE_URL")
FILMS_USER, CEMENT_USER = 900004, 900003


def run(coro_fn):
    """psycopg's async mode needs a selector event loop on Windows."""
    async def main():
        db = Database(URL, max_size=2)
        await db.open()
        try:
            return await coro_fn(db)
        finally:
            await db.close()
    if sys.platform == "win32":
        return asyncio.run(main(), loop_factory=asyncio.SelectorEventLoop)
    return asyncio.run(main())


def query(db, sql, user=FILMS_USER, plants=None, timeout_ms=8000, max_cost=1e9):
    return db.run_nl_query(user_id=user, plant_ids=plants, sql=sql, meter_shift="0 minutes",
                           timeout_ms=timeout_ms, max_plan_cost=max_cost)


@unittest.skipUnless(URL, "set NL_TEST_DATABASE_URL to run database integration tests")
class RunNlQuery(unittest.TestCase):
    def test_rls_scopes_rows_to_the_user(self):
        async def go(db):
            films = await query(db, "SELECT plant_name FROM nl.v_plant ORDER BY 1")
            cement = await query(db, "SELECT plant_name FROM nl.v_plant ORDER BY 1", user=CEMENT_USER)
            return films, cement
        films, cement = run(go)
        self.assertEqual([r[0] for r in films.rows], ["DEMO FILMS F1", "DEMO FILMS F2"])
        self.assertTrue(cement.rows)
        self.assertFalse({r[0] for r in cement.rows} & {"DEMO FILMS F1", "DEMO FILMS F2"})
        self.assertEqual(films.columns, ["plant_name"])

    def test_ui_scope_narrows(self):
        async def go(db):
            all_rows = await query(db, "SELECT plant_name FROM nl.v_plant")
            one = await query(db, "SELECT plant_name FROM nl.v_plant", plants=[900003])
            return all_rows, one
        all_rows, one = run(go)
        self.assertEqual(len(all_rows.rows), 2)
        self.assertEqual(len(one.rows), 1)

    def test_reader_cannot_escape_even_without_the_validator(self):
        attacks = [
            "SELECT set_config('app.user_id', '900001', true)",
            "SELECT count(*) FROM public.plant",
            "SELECT count(*) FROM nl_app.message",
            "DELETE FROM nl_app.query_cache",
        ]
        async def go(db):
            out = []
            for sql in attacks:
                try:
                    await query(db, sql)
                    out.append((sql, "ran"))
                except QueryError as e:
                    out.append((sql, str(e)))
            return out
        for sql, outcome in run(go):
            with self.subTest(sql):
                self.assertNotEqual(outcome, "ran")

    def test_timeout_and_cost_cap(self):
        async def go(db):
            errs = []
            for kw in ({"timeout_ms": 300}, {"max_cost": 1}):
                try:
                    await query(db, "SELECT count(*) FROM generate_series(1, 200000000)", **kw)
                    errs.append("ran")
                except QueryError as e:
                    errs.append(str(e))
            return errs
        timeout_err, cost_err = run(go)
        self.assertIn("exceeded", timeout_err)
        self.assertIn("too expensive", cost_err)

    def test_plant_names_follow_rls_and_scope(self):
        async def go(db):
            kw = {"meter_shift": "0 minutes", "timeout_ms": 8000}
            return (await db.plant_names(user_id=FILMS_USER, plant_ids=None, **kw),
                    await db.plant_names(user_id=FILMS_USER, plant_ids=[900003], **kw),
                    await db.plant_names(user_id=123456789, plant_ids=None, **kw))
        films, narrowed, unknown = run(go)
        self.assertEqual(films, ["DEMO FILMS F1", "DEMO FILMS F2"])
        self.assertEqual(len(narrowed), 1)
        self.assertEqual(unknown, [])

    def test_measures_are_numeric_so_round_works(self):
        # Migration 028: round(x, 2) is only defined for numeric; this failed on double precision.
        res = run(lambda db: query(db, "SELECT round(sum(consumption_kwh), 2), round(max(peak_kw), 2),"
                                       " round(avg(power_factor), 3) FROM nl.v_meter_daily d"
                                       " JOIN nl.v_meter_15min m USING (plant_name, date)"))
        self.assertEqual(len(res.rows), 1)

    def test_meter_views_work(self):
        res = run(lambda db: query(db, "SELECT plant_name, sum(consumption_kwh) FROM nl.v_meter_daily GROUP BY 1"))
        self.assertTrue(res.rows)
        self.assertTrue(all(r[0].startswith("DEMO FILMS") or r[0].startswith("plant ") for r in res.rows))


@unittest.skipUnless(URL, "set NL_TEST_DATABASE_URL to run database integration tests")
class StoreTables(unittest.TestCase):
    def test_conversation_memory_cache_feedback(self):
        key = uuid.uuid4().hex

        async def go(db):
            st = Store(db)
            conv, summary = await st.conversation(FILMS_USER, None, "kwh by plant", {"plants": []})
            same, _ = await st.conversation(FILMS_USER, conv, "ignored", {})
            stolen, _ = await st.conversation(CEMENT_USER, conv, "other user", {})   # not theirs: new one
            mid = await st.add_message(conversation_id=conv, user_id=FILMS_USER, question="kwh by plant?",
                                       standalone_q="kWh by plant?", intent="data", sql="SELECT 1", chart={"type": "kpi"},
                                       assumptions=["x"], row_count=1, summary="ok", error=None,
                                       usage=[{"step": "router"}], latency_ms=5)
            recent = await st.recent_turns(FILMS_USER, conv)
            other_recent = await st.recent_turns(CEMENT_USER, conv)
            await st.cache_put(key, FILMS_USER, "SELECT 1", {"type": "kpi"})
            hit, other_hit = await st.cache_get(key, FILMS_USER), await st.cache_get(key, CEMENT_USER)
            fb_own, fb_other = await st.set_feedback(FILMS_USER, mid, 1), await st.set_feedback(CEMENT_USER, mid, -1)
            msgs = await st.messages(FILMS_USER, conv)
            listed = await st.conversations(FILMS_USER)
            ex = await st.examples("kwh by plant", frozenset({"nl.v_meter_daily"}))
            return conv, same, stolen, recent, other_recent, hit, other_hit, fb_own, fb_other, msgs, listed, ex

        conv, same, stolen, recent, other_recent, hit, other_hit, fb_own, fb_other, msgs, listed, ex = run(go)
        self.assertEqual(same, conv)
        self.assertNotEqual(stolen, conv)
        self.assertEqual(recent, [{"question": "kWh by plant?", "sql": "SELECT 1", "row_count": 1}])
        self.assertEqual(other_recent, [])
        self.assertEqual(hit, ("SELECT 1", {"type": "kpi"}))
        self.assertIsNone(other_hit)
        self.assertTrue(fb_own)
        self.assertFalse(fb_other)
        self.assertEqual(msgs[-1]["feedback"], 1)
        self.assertIn(conv, [c["id"] for c in listed])
        self.assertIsInstance(ex, list)


if __name__ == "__main__":
    unittest.main()
