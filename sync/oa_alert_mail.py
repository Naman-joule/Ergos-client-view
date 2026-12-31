"""Month-end OA warning e-mail: asks the web app for the group's warning and sends it (sync/systemd, sync/k8s).

The warning is worked out by the web app, from the same figures as the Overview's pop-up (POST /api/internal/oa-alert),
so the wording and numbers match the screen. This job only owns the schedule and the sending: each day it asks for the
e-mail, and sends it when the web app returns one. The web app returns one only from the 15th of the consumption month
to its last day, and only when some plant holds OA that would lapse.

    python sync/oa_alert_mail.py              # the scheduled run: send today's e-mail if there is one
    python sync/oa_alert_mail.py --dry-run    # ask, print the e-mail's subject and text; sends nothing

Environment (sync/.env, or the systemd / k8s secret):
    ERGOS_WEB_URL          the web app's address, e.g. https://ergos-view.example
    NL_SERVICE_SECRET      the same secret as the web app's (at least 32 characters); it signs the request token
    ALERT_SERVICE_USER_ID  the web user whose plants make up the group (active, with view_today); its access decides
                           which plants are listed
    ALERT_MAIL_TO          recipients, comma-separated
    SMTP_HOST              default smtp.gmail.com
    SMTP_PORT              default 465 (SSL); 587 uses STARTTLS
    SMTP_USER, SMTP_PASS   the mailbox and its app password
    MAIL_FROM              the From address (default SMTP_USER)
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import hmac
import json
import logging
import os
import smtplib
import sys
import time
import urllib.error
import urllib.request
from email.message import EmailMessage
from email.utils import formatdate, make_msgid
from pathlib import Path

from dotenv import find_dotenv, load_dotenv

sync_dir = Path(__file__).resolve().parent
load_dotenv(find_dotenv(usecwd=True))
load_dotenv(sync_dir / ".env")
load_dotenv(sync_dir.parent / ".env")

log = logging.getLogger("oa_alert_mail")
ENDPOINT = "/api/internal/oa-alert"
TOKEN_TTL_SECONDS = 60  # the web app refuses a token that lives longer than 120 seconds


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def service_token(secret: str, user_id: int, now: int | None = None) -> str:
    """A short-lived HS256 token the web app's verifyServiceToken accepts (iss nl_service, aud ergos-web)."""
    iat = int(time.time()) if now is None else now
    header = {"alg": "HS256", "typ": "JWT"}
    payload = {"iss": "nl_service", "aud": "ergos-web", "sub": str(user_id), "iat": iat, "exp": iat + TOKEN_TTL_SECONDS, "plants": []}
    signing = f"{b64url(json.dumps(header, separators=(',', ':')).encode())}.{b64url(json.dumps(payload, separators=(',', ':')).encode())}"
    sig = hmac.new(secret.encode(), signing.encode(), hashlib.sha256).digest()
    return f"{signing}.{b64url(sig)}"


def fetch_mail(base_url: str, token: str) -> dict:
    req = urllib.request.Request(base_url.rstrip("/") + ENDPOINT, data=b"{}", method="POST",
                                 headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=120) as res:
            return json.loads(res.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")[:300]
        raise RuntimeError(f"the web app refused the request: HTTP {e.code} {detail}") from e


def build_message(mail: dict, sender: str, recipients: list[str]) -> EmailMessage:
    msg = EmailMessage()
    msg["Subject"] = mail["subject"]
    msg["From"] = sender
    msg["To"] = ", ".join(recipients)
    msg["Date"] = formatdate(localtime=True)
    msg["Message-ID"] = make_msgid()
    msg.set_content(mail["text"])
    msg.add_alternative(mail["html"], subtype="html")
    return msg


def send(msg: EmailMessage) -> None:
    host = os.environ.get("SMTP_HOST", "").strip() or "smtp.gmail.com"
    port = int(os.environ.get("SMTP_PORT", "").strip() or 465)
    user = os.environ["SMTP_USER"].strip()
    password = os.environ["SMTP_PASS"].strip()
    if port == 465:
        with smtplib.SMTP_SSL(host, port, timeout=60) as s:
            s.login(user, password)
            s.send_message(msg)
    else:
        with smtplib.SMTP(host, port, timeout=60) as s:
            s.starttls()
            s.login(user, password)
            s.send_message(msg)


def recipients() -> list[str]:
    return [a.strip() for a in os.environ.get("ALERT_MAIL_TO", "").split(",") if a.strip()]


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--dry-run", action="store_true", help="ask the web app and print the e-mail; send nothing")
    args = p.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

    base = os.environ.get("ERGOS_WEB_URL", "").strip()
    secret = os.environ.get("NL_SERVICE_SECRET", "").strip()
    user_id = os.environ.get("ALERT_SERVICE_USER_ID", "").strip()
    if not base or len(secret) < 32 or not user_id.isdigit():
        log.error("set ERGOS_WEB_URL, NL_SERVICE_SECRET (32+ characters) and ALERT_SERVICE_USER_ID")
        return 1
    to = recipients()
    if not to and not args.dry_run:
        log.error("set ALERT_MAIL_TO")
        return 1

    try:
        result = fetch_mail(base, service_token(secret, int(user_id)))
    except (RuntimeError, OSError, ValueError) as e:
        log.error("could not get the month-end warning: %s", e)
        return 1

    mail = result.get("mail")
    if not mail:
        log.info("no month-end warning to send today (%s)", result.get("reason") or "nothing would lapse")
        return 0

    if args.dry_run:
        print(f"Subject: {mail['subject']}")
        print(f"To: {', '.join(to) or '(ALERT_MAIL_TO not set)'}")
        print()
        print(mail["text"])
        return 0

    sender = os.environ.get("MAIL_FROM", "").strip() or os.environ.get("SMTP_USER", "").strip()
    if not sender or not os.environ.get("SMTP_USER") or not os.environ.get("SMTP_PASS"):
        log.error("set SMTP_USER and SMTP_PASS (and MAIL_FROM if different)")
        return 1
    try:
        send(build_message(mail, sender, to))
    except (smtplib.SMTPException, OSError) as e:
        log.error("could not send the warning: %s", e)
        return 1
    log.info("sent %r to %s", mail["subject"], ", ".join(to))
    return 0


if __name__ == "__main__":
    sys.exit(main())
