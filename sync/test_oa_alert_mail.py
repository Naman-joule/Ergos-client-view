"""Tests for oa_alert_mail.py: the request token and the e-mail's message. No network, no SMTP."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import unittest

import oa_alert_mail as m

SECRET = "x" * 40


def unb64(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


class TokenTest(unittest.TestCase):
    def test_token_is_hs256_with_the_claims_the_web_app_checks(self):
        tok = m.service_token(SECRET, 42, now=1_000_000)
        head, body, sig = tok.split(".")
        self.assertEqual(json.loads(unb64(head)), {"alg": "HS256", "typ": "JWT"})
        claims = json.loads(unb64(body))
        self.assertEqual(claims["iss"], "nl_service")
        self.assertEqual(claims["aud"], "ergos-web")
        self.assertEqual(claims["sub"], "42")
        self.assertEqual(claims["iat"], 1_000_000)
        self.assertEqual(claims["exp"] - claims["iat"], 60)  # the web app refuses more than 120 seconds
        expected = hmac.new(SECRET.encode(), f"{head}.{body}".encode(), hashlib.sha256).digest()
        self.assertTrue(hmac.compare_digest(unb64(sig), expected))

    def test_a_different_secret_gives_a_different_signature(self):
        a = m.service_token(SECRET, 42, now=5).split(".")[2]
        b = m.service_token("y" * 40, 42, now=5).split(".")[2]
        self.assertNotEqual(a, b)


class MessageTest(unittest.TestCase):
    def test_text_and_html_parts_with_recipients(self):
        mail = {"subject": "OA power may go unused by 31 Dec · Acme", "text": "plain words", "html": "<p>html words</p>"}
        msg = m.build_message(mail, "Ergos <billing@example.com>", ["a@example.com", "b@example.com"])
        self.assertEqual(msg["Subject"], mail["subject"])
        self.assertEqual(msg["To"], "a@example.com, b@example.com")
        self.assertEqual(msg.get_body(preferencelist=("plain",)).get_content().strip(), "plain words")
        self.assertIn("html words", msg.get_body(preferencelist=("html",)).get_content())


if __name__ == "__main__":
    unittest.main()
