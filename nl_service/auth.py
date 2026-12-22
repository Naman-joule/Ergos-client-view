"""Who is asking: a short-lived JWT minted by the Next.js route on Vercel after its own session check.

The browser never talks to this service. Next.js verifies the ecv_session cookie (requireUser),
then signs {sub, perms, plants} with NL_SERVICE_SECRET for at most 2 minutes.
"""
from __future__ import annotations

from dataclasses import dataclass

import jwt

ISSUER = "ergos-web"
AUDIENCE = "nl_service"
MAX_LIFETIME_S = 120
REQUIRED_PERMISSION = "view_nl_query"


class AuthError(Exception):
    pass


@dataclass(frozen=True)
class Principal:
    user_id: int
    permissions: frozenset[str]
    plant_ids: tuple[int, ...]          # plants selected in the UI; empty = all the user can access


def verify(token: str, secret: str) -> Principal:
    if not secret:
        raise AuthError("service secret is not configured")
    try:
        claims = jwt.decode(token, secret, algorithms=["HS256"], audience=AUDIENCE, issuer=ISSUER,
                            options={"require": ["exp", "iat", "sub"]})
    except jwt.PyJWTError as e:
        raise AuthError(f"invalid token: {e}") from None
    if claims["exp"] - claims["iat"] > MAX_LIFETIME_S:
        raise AuthError("token lifetime too long")
    try:
        user_id = int(claims["sub"])
        perms = frozenset(str(p) for p in claims.get("perms", []))
        plants = tuple(sorted({int(p) for p in claims.get("plants", [])}))
    except (TypeError, ValueError):
        raise AuthError("malformed claims") from None
    if REQUIRED_PERMISSION not in perms:
        raise AuthError("missing permission view_nl_query")
    return Principal(user_id, perms, plants)
