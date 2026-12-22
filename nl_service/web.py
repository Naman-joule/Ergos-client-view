"""Calls back into the web app for figures the app computes in code rather than SQL (catalog `virtual: true` views).

The app's savings (Realised: UPSLDC settled units, ToD tariff, FPPA, duty, solar and IEX cost; Projected: ergOS
statements re-priced) live in TypeScript. Re-writing them as SQL would drift from the page, so the service asks the
app: POST {web_url}/api/internal/nl/bill-savings with a 60-second token signed with NL_SERVICE_SECRET
(iss nl_service, aud ergos-web, sub = user). The app runs it as that user (RLS) and re-checks their permissions.
"""
from __future__ import annotations

import time

import httpx
import jwt

from .db import QueryError

TIMEOUT_S = 45.0


class WebApp:
    def __init__(self, base_url: str, secret: str, client: httpx.AsyncClient | None = None):
        self.base_url = base_url.rstrip("/")
        self.secret = secret
        self.client = client or httpx.AsyncClient(timeout=TIMEOUT_S)

    async def close(self) -> None:
        await self.client.aclose()

    def _token(self, user_id: int, plant_ids: list[int]) -> str:
        now = int(time.time())
        return jwt.encode({"iss": "nl_service", "aud": "ergos-web", "sub": str(user_id), "iat": now, "exp": now + 60,
                           "plants": list(plant_ids)}, self.secret, algorithm="HS256")

    async def bill_savings(self, user_id: int, plant_ids: list[int], plants: list[str] | None,
                           from_month: str, to_month: str) -> tuple[list[dict], list[str]]:
        """Rows as the Savings page computes them, and any plant names the app didn't recognise."""
        try:
            r = await self.client.post(
                f"{self.base_url}/api/internal/nl/bill-savings",
                json={"plants": plants, "from": from_month, "to": to_month},
                headers={"Authorization": f"Bearer {self._token(user_id, plant_ids)}"})
        except httpx.HTTPError as e:
            raise QueryError(f"savings figures unavailable: {e}") from None
        if r.status_code != 200:
            try:
                reason = r.json().get("error")
            except ValueError:
                reason = None
            raise QueryError(f"savings figures unavailable ({r.status_code}): {reason or r.reason_phrase}")
        out = r.json()
        return list(out.get("rows") or []), list(out.get("unknown_plants") or [])
