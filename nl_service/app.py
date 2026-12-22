"""FastAPI entry point. Run on the server behind nginx/caddy (TLS):
    uvicorn nl_service.app:app --host 127.0.0.1 --port 8090
Only Next.js (on Vercel) calls it, with a per-request JWT; see auth.py.
"""
from __future__ import annotations

import json
import logging
import time
from collections import defaultdict, deque
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from . import catalog as catalog_mod
from . import settings as settings_mod
from .auth import AuthError, Principal, verify
from .db import Database, QueryError, Store
from .llm import Claude
from .pipeline import Deps, answer, rerun
from .validate import ValidationError
from .web import WebApp

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
log = logging.getLogger("nl_service")

STATE: dict = {}


@asynccontextmanager
async def lifespan(_app: FastAPI):
    s = settings_mod.load()
    if not s.database_url or not s.service_secret:
        raise RuntimeError("NL_DATABASE_URL and NL_SERVICE_SECRET must be set (see nl_service/.env.example)")
    if len(s.service_secret) < 32 or s.service_secret == "CHANGE_ME":
        # the web app refuses shorter secrets too, so every request would fail with 401
        raise RuntimeError("NL_SERVICE_SECRET must be the same 32+ character value as the web app's (Vercel) NL_SERVICE_SECRET")
    cat = catalog_mod.load(s.catalog_path)
    web = WebApp(s.web_url, s.service_secret) if s.web_url else None
    if web is None and cat.virtual_names():
        log.warning("NL_WEB_URL is not set: hiding %s", ", ".join(sorted(cat.virtual_names())))
        cat = cat.without_virtual()
    db = Database(s.database_url)
    await db.open()
    STATE["deps"] = Deps(settings=s, catalog=cat, claude=Claude(s, cat), db=db, store=Store(db), web=web)
    STATE["rate"] = defaultdict(deque)
    log.info("nl_service ready: catalog v%s (%s), %d views", cat.version, cat.fingerprint, len(cat.views))
    try:
        yield
    finally:
        await db.close()
        if web is not None:
            await web.close()


app = FastAPI(title="Ask Ergos", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


def principal(authorization: str = Header(default="")) -> Principal:
    scheme, _, token = authorization.partition(" ")
    if scheme.lower() != "bearer" or not token:
        raise HTTPException(401, "missing bearer token")
    try:
        return verify(token, STATE["deps"].settings.service_secret)
    except AuthError as e:
        raise HTTPException(401, str(e)) from None


def _rate_limit(p: Principal) -> None:
    s = STATE["deps"].settings
    window = STATE["rate"][p.user_id]
    now = time.monotonic()
    while window and now - window[0] > s.rate_limit_window_s:
        window.popleft()
    if len(window) >= s.rate_limit_questions:
        raise HTTPException(429, "too many questions; please wait a few minutes")
    window.append(now)


class AskIn(BaseModel):
    question: str = Field(min_length=2, max_length=1000)
    conversation_id: int | None = None


class FeedbackIn(BaseModel):
    message_id: int
    value: int = Field(description="1 = helpful, -1 = not helpful")


@app.get("/healthz")
async def healthz():
    await STATE["deps"].db.ping()
    return {"ok": True}


@app.post("/ask")
async def ask(body: AskIn, p: Principal = Depends(principal)):
    _rate_limit(p)

    async def sse():
        async for ev in answer(STATE["deps"], p, body.question.strip(), body.conversation_id):
            yield f"event: {ev['event']}\ndata: {json.dumps(ev['data'], default=str)}\n\n"

    return StreamingResponse(sse(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.post("/feedback")
async def feedback(body: FeedbackIn, p: Principal = Depends(principal)):
    if body.value not in (1, -1):
        raise HTTPException(422, "value must be 1 or -1")
    if not await STATE["deps"].store.set_feedback(p.user_id, body.message_id, body.value):
        raise HTTPException(404, "message not found")
    return {"ok": True}


@app.get("/conversations")
async def conversations(p: Principal = Depends(principal)):
    return await STATE["deps"].store.conversations(p.user_id)


@app.get("/conversations/{conversation_id}")
async def conversation_messages(conversation_id: int, p: Principal = Depends(principal)):
    return await STATE["deps"].store.messages(p.user_id, conversation_id)


@app.post("/messages/{message_id}/rerun")
async def rerun_message(message_id: int, p: Principal = Depends(principal)):
    """Re-run a saved answer's SQL (no model call). Counts against the rate limit like a question."""
    _rate_limit(p)
    try:
        out = await rerun(STATE["deps"], p, message_id)
    except ValidationError:
        raise HTTPException(422, "the saved query is no longer allowed") from None
    except QueryError as e:
        raise HTTPException(422, f"the saved query failed: {e}") from None
    if out is None:
        raise HTTPException(404, "message not found")
    return out
