"""Ask one question end to end from the command line, without Next.js. Spends real tokens.
Uses nl_service/.env (NL_DATABASE_URL, ANTHROPIC_API_KEY). On the server:
    python -m nl_service.smoke --user 1 "Total consumption per plant last month"
    python -m nl_service.smoke --user 1 --conversation 12 "Now split it by week"
"""
from __future__ import annotations

import argparse
import asyncio
import json
import logging
import sys

from . import catalog as catalog_mod
from . import settings as settings_mod
from .auth import Principal
from .db import Database, Store
from .llm import Claude
from .pipeline import Deps, answer

ALL_PERMS = frozenset({"view_today", "view_savings", "view_iex", "view_banking", "view_billing", "view_nl_query"})


async def main(args: argparse.Namespace) -> None:
    s = settings_mod.load()
    cat = catalog_mod.load(s.catalog_path)
    db = Database(s.database_url, max_size=2)
    await db.open()
    try:
        deps = Deps(settings=s, catalog=cat, claude=Claude(s, cat), db=db, store=Store(db))
        p = Principal(args.user, ALL_PERMS, tuple(args.plant or ()))
        async for ev in answer(deps, p, args.question, args.conversation):
            kind, data = ev["event"], ev["data"]
            if kind == "summary":
                print(data["text"], end="", flush=True)
            elif kind == "result":
                print(f"\n[result] {data['row_count']} rows, chart={data['chart']}\n[sql] {data['sql']}")
                for row in data["rows"][:10]:
                    print("   ", row)
            elif kind == "done":
                print(f"\n[done] message {data['message_id']} in {data['latency_ms']} ms")
                for u in data["usage"]:
                    print("   ", json.dumps(u))
            else:
                print(f"[{kind}] {json.dumps(data)}")
    finally:
        await db.close()


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("question")
    ap.add_argument("--user", type=int, required=True, help="app user id; their RLS access applies")
    ap.add_argument("--plant", type=int, action="append", help="narrow to plant id (repeatable)")
    ap.add_argument("--conversation", type=int, help="continue a conversation id")
    a = ap.parse_args()
    logging.basicConfig(level=logging.INFO, format="[log] %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)
    logging.getLogger("httpx2").setLevel(logging.WARNING)
    if sys.platform == "win32":
        asyncio.run(main(a), loop_factory=asyncio.SelectorEventLoop)
    else:
        asyncio.run(main(a))
