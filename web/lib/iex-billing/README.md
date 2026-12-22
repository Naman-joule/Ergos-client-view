# IEX billing (`/iex-billing`)

One page for Joulewise staff, issued in the name of **Aayuda Energy Ventures LLP**. Switched on for A65 (Haldiram Snacks,
plant 7) and Campa, Muzaffarnagar (Bharatiyam Beverages, plant 13): `BILLING_PLANTS` in `calc.ts` names each plant's client
and site.

## What it does

- **Month calendar** of the plant's IEX trading (from the synced `iex_dor_day`): each traded day with its markets and
  amounts, and whether it is on a statement yet. A report with no energy and no amount isn't counted as traded.
- **Make a statement** for a range of days already traded. Every traded day (date and market) in the range not on a
  statement yet goes on it. Each day's Daily Obligation Report is fetched from IEX's API as JSON (IEX's API gives no PDF)
  and its total must equal the synced copy, else nothing is made. Two files are kept:
  - **Statement (Word)**: "Statement of IEX Power Purchased", in Aayuda's layout: client, trading entity, period; total
    energy, total reimbursement, delivery days; a row per report (date, kWh, energy purchased charge, charges and fees
    excluding GST, GST, total, annexure number); the cross-subsidy surcharge note.
  - **Obligations (PDF)**: IEX's reports printed from the JSON in IEX's layout, 2 pages each, labelled Annexure 1, 2, …
    in the statement's order.
- **Email** a statement (or only the payment position, or a funding request) from Aayuda's mailbox: To, CC, "Dear …",
  1. Power Trading Summary, 2. Payments & Outstanding Summary (the wallet as on a date: trading cost, less payments
  received, adjustments, current outstanding or balance in hand), 3. Payment & Funding (with optional funding for days to
  come, suggested from the last 30 traded days). The body is built on the server; Preview shows exactly what Send sends.
  The Word file and the PDF are attached, checked against their hashes; the logo is inline.
- **Wallet**: payments received (optionally against a statement), adjustments, an opening balance; less IEX's daily totals
  from the wallet's start (the opening balance's date, else the earliest of the first entry and the first statement).
- **Logo**: uploaded once on the page (made at most 400 px wide; JPEG unless it has see-through parts) and kept in the
  billing file store; on every Word statement and email.

## Rules (migration 028, enforced in the database)

- A day and market is on at most one live statement. Cancelling a statement (with a reason) frees its days.
- A statement never changes and is never deleted; only cancelled, once. Its days must exist in `iex_dor_day`, match its
  amount and MWh exactly, and add up to the statement.
- An email is recorded before it is sent, then marked sent (with the message id) or failed (with the error), once. It is
  never edited or deleted. 1–10 To, up to 10 CC, every address checked.
- Wallet entries are only added; a wrong one is voided with a reason.
- Rights: `iex_billing` (admin, manager) to see; `iex_billing_make` (admin) to make, cancel, record payments, email.
  Client users see nothing. Everything is limited to plants the user can see.

## Settings

| Variable | |
|---|---|
| `IEX_DOR_LOGIN_USER_ID`, `IEX_DOR_BEARER_TOKEN`, `IEX_DOR_COOKIE` | IEX's API |
| `SMTP_USER`, `SMTP_PASS` | Aayuda's Google Workspace mailbox and an **app password** for it |
| `MAIL_FROM` | e.g. `Aayuda Energy <billing@…>` (default: `SMTP_USER`) |
| `SMTP_HOST`, `SMTP_PORT` | default `smtp.gmail.com`, `465` |
| `MAIL_REPLY_TO`, `MAIL_BCC` | optional; `MAIL_BCC` gets a copy of every email |
| `OBLIGATION_FTP_URL` | where files and the logo are kept: `<root>/iex-billing/` |
| `LEDGER_FILE_DIR` | local test copy only (ignored on Vercel): keep files on this machine instead of the FTP |
| `IEX_BILLING_MAIL_DIR` | local test copy only: write each email as an `.eml` there instead of sending it |
| `IEX_BILLING_SYNCED_COPY=1` | local test copy only: print days from the synced copy, marked TEST |

## Files

| File | |
|---|---|
| `calc.ts` | plants, statement rows and totals, periods, advance suggestion (pure) |
| `service.ts` | page data, making and cancelling statements, files, the logo, email preview and send |
| `docx/statement.ts` | the Word statement |
| `email.ts` | the email body and subject, addresses (pure) |
| `mailer.ts` | SMTP, or the test folder |
| `wallet.ts` | the wallet |
| `dor.ts` | IEX's API |
| `pdf/day.ts`, `pdf/kit.ts` | a day printed from IEX's JSON; the PDF kit and merge |
| `files.ts` | the file store |
| `errors.ts`, `api.ts`, `money.ts` | refusals in words, the route wrapper, rupees and paise |

Tests: `tests/iex-billing.test.ts` (made-up figures only) and `db/tests/iex_billing_rules.sql`.
