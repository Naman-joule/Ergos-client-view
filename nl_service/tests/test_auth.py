"""Service JWT checks: no network, no database."""
import time
import unittest

import jwt

from nl_service.auth import AuthError, verify

SECRET = "test-secret-that-is-long-enough-for-hs256-0123456789"


def token(**over):
    now = int(time.time())
    claims = {"iss": "ergos-web", "aud": "nl_service", "sub": "42", "iat": now, "exp": now + 60,
              "perms": ["view_today", "view_nl_query"], "plants": [7, 3]}
    claims.update(over)
    claims = {k: v for k, v in claims.items() if v is not None}
    return jwt.encode(claims, over.pop("_secret", SECRET), algorithm="HS256")


class Verify(unittest.TestCase):
    def test_valid(self):
        p = verify(token(), SECRET)
        self.assertEqual(p.user_id, 42)
        self.assertEqual(p.plant_ids, (3, 7))
        self.assertIn("view_today", p.permissions)

    def test_rejects(self):
        now = int(time.time())
        bad = {
            "wrong secret": jwt.encode({"iss": "ergos-web", "aud": "nl_service", "sub": "1", "iat": now,
                                        "exp": now + 60, "perms": ["view_nl_query"]}, "x" * 40, algorithm="HS256"),
            "expired": token(iat=now - 300, exp=now - 200),
            "wrong audience": token(aud="other"),
            "wrong issuer": token(iss="someone"),
            "no permission": token(perms=["view_today"]),
            "lifetime too long": token(exp=now + 3600),
            "no sub": token(sub=None),
            "bad plants": token(plants=["x"]),
            "alg none": jwt.encode({"sub": "1"}, None, algorithm="none"),
        }
        for name, t in bad.items():
            with self.subTest(name), self.assertRaises(AuthError):
                verify(t, SECRET)

    def test_empty_secret_refused(self):
        with self.assertRaises(AuthError):
            verify(token(), "")


if __name__ == "__main__":
    unittest.main()
