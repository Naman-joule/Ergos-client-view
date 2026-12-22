// The plant's IEX wallet: what it has paid in, less what its IEX trading has cost.
//   balance = live entries (opening balance, receipts, adjustments) − IEX's daily totals (iex_dor_day.total_rs) from the
//             wallet's start: its opening balance's date, else the earliest of its first entry and its first statement.
//             The opening balance is the balance at the start of its day, so that day's trading counts against it.
// As on a date, only entries dated by then and the trading up to then count (the email's payment position).
// Entries are only ever added; a wrong one is voided with a reason (the database enforces both, migration 033).
import 'server-only';
import type { SessionUser } from '@/lib/auth';
import { withUserWrite, type Query } from '@/lib/db';
import { istToday } from '@/lib/time';
import { BillingError, fromDb } from './errors.ts';
import { readRupees, type Paise } from './money.ts';
import { BILLING_PLANTS, periodText } from './calc.ts';
import { isIso, p2, people } from './service.ts';

export type WalletKind = 'OPENING' | 'RECEIPT' | 'ADJUSTMENT';
export interface WalletEntry {
  id: number; kind: WalletKind; date: string; amount: Paise; reference: string | null; note: string | null;
  statement: { id: number; period: string } | null; createdBy: string | null; createdAt: string;
  voided: null | { at: string; by: string | null; reason: string };
}
export interface Wallet {
  start: string | null;               // null: no entries and no statement yet
  asOn: string;
  opening: Paise; received: Paise; adjusted: Paise;
  consumed: Paise; consumedDays: number; lastDay: string | null;
  balance: Paise | null;
  perDay: Paise | null;               // average IEX obligation of the last 30 traded days
  daysLeft: number | null;            // balance ÷ perDay, when the balance is positive
  months: { month: string; consumed: Paise; received: Paise }[];   // newest first, from the start
  entries: WalletEntry[];
}

export async function walletOf(q: Query, plantId: number, asOn: string = istToday()): Promise<Wallet> {
  const rows = await q<Record<string, string | number | null>>(
    `SELECT w.id, w.kind, to_char(w.entry_date, 'YYYY-MM-DD') AS d, w.amount, w.reference, w.note, w.statement_id AS sid,
            to_char(x.period_from, 'YYYY-MM-DD') AS sf, to_char(x.period_to, 'YYYY-MM-DD') AS st, w.created_by,
            to_char(w.created_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY, HH24:MI') AS created, w.voided_by,
            to_char(w.voided_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY, HH24:MI') AS voided, w.void_reason
       FROM iex_wallet_entry w LEFT JOIN iex_statement x ON x.id = w.statement_id
      WHERE w.plant_id = $1 ORDER BY w.entry_date DESC, w.id DESC`, [plantId]);
  const names = await people(q, rows.flatMap((r) => [Number(r.created_by), Number(r.voided_by)]));
  const entries: WalletEntry[] = rows.map((r) => ({
    id: Number(r.id), kind: r.kind as WalletKind, date: String(r.d), amount: p2(r.amount!), reference: r.reference as string | null,
    note: r.note as string | null, statement: r.sid ? { id: Number(r.sid), period: periodText(String(r.sf), String(r.st), true) } : null, createdBy: names.get(Number(r.created_by)) ?? null, createdAt: String(r.created),
    voided: r.voided ? { at: String(r.voided), by: names.get(Number(r.voided_by)) ?? null, reason: String(r.void_reason) } : null,
  }));
  const live = entries.filter((e) => !e.voided && e.date <= asOn);
  const opening = live.find((e) => e.kind === 'OPENING');
  const [first] = await q<{ d: string | null }>(`SELECT to_char(min(period_from), 'YYYY-MM-DD') AS d FROM iex_statement WHERE plant_id = $1 AND cancelled_at IS NULL`, [plantId]);
  const starts = [...live.map((e) => e.date), ...(first?.d ? [first.d] : [])].sort();
  const start = opening?.date ?? starts[0] ?? null;
  const sumOf = (k: WalletKind) => live.filter((e) => e.kind === k).reduce((s, e) => s + e.amount, 0);

  const [avg] = await q<{ a: string | null }>(
    `SELECT avg(t) AS a FROM (SELECT sum(total_rs) AS t FROM iex_dor_day WHERE plant_id = $1 AND delivery_date < $2 AND (total_rs <> 0 OR traded_mwh <> 0)
       GROUP BY delivery_date ORDER BY delivery_date DESC LIMIT 30) x`, [plantId, istToday()]);
  const perDay = avg?.a != null ? Math.round(Number(avg.a) * 100) : null;

  if (!start || start > asOn) return { start: null, asOn, opening: 0, received: 0, adjusted: 0, consumed: 0, consumedDays: 0, lastDay: null, balance: null, perDay, daysLeft: null, months: [], entries };

  const byMonth = await q<{ m: string; t: string; n: string; last: string }>(
    `SELECT to_char(delivery_date, 'YYYY-MM') AS m, sum(total_rs) AS t, count(DISTINCT delivery_date) FILTER (WHERE total_rs <> 0 OR traded_mwh <> 0) AS n,
            to_char(max(delivery_date), 'YYYY-MM-DD') AS last
       FROM iex_dor_day WHERE plant_id = $1 AND delivery_date BETWEEN $2 AND $3 GROUP BY 1 ORDER BY 1 DESC`, [plantId, start, asOn]);
  const consumed = byMonth.reduce((s, r) => s + p2(r.t), 0);
  const balance = live.reduce((s, e) => s + e.amount, 0) - consumed;
  const recByMonth = new Map<string, Paise>();
  for (const e of live) if (e.kind === 'RECEIPT') recByMonth.set(e.date.slice(0, 7), (recByMonth.get(e.date.slice(0, 7)) ?? 0) + e.amount);
  const monthKeys = [...new Set([...byMonth.map((r) => r.m), ...recByMonth.keys()])].sort().reverse();
  return {
    start, asOn, opening: opening?.amount ?? 0, received: sumOf('RECEIPT'), adjusted: sumOf('ADJUSTMENT'),
    consumed, consumedDays: byMonth.reduce((s, r) => s + Number(r.n), 0), lastDay: byMonth[0]?.last ?? null,
    balance, perDay, daysLeft: perDay && perDay > 0 && balance > 0 ? Math.floor(balance / perDay) : null,
    months: monthKeys.map((m) => ({ month: m, consumed: p2(byMonth.find((r) => r.m === m)?.t ?? 0), received: recByMonth.get(m) ?? 0 })),
    entries,
  };
}

const KINDS = new Set<WalletKind>(['OPENING', 'RECEIPT', 'ADJUSTMENT']);

export async function addWalletEntry(user: SessionUser, plantId: number, b: Record<string, unknown>) {
  if (!BILLING_PLANTS.has(plantId)) throw new BillingError('IEX billing isn’t switched on for this plant.', 404);
  const kind = String(b.kind ?? '') as WalletKind;
  if (!KINDS.has(kind)) throw new BillingError('Pick what the entry is.');
  const date = String(b.date ?? '');
  if (!isIso(date)) throw new BillingError('Pick the date.');
  if (date > istToday()) throw new BillingError('A wallet entry can’t be dated in the future.');
  const amount = typeof b.amount === 'string' ? readRupees(b.amount) : null;
  if (amount == null) throw new BillingError('Enter the amount in rupees.');
  if (Math.abs(amount) > 100_000_000_00) throw new BillingError('That amount is too large.');
  if (kind === 'RECEIPT' && amount <= 0) throw new BillingError('A payment received is above zero.');
  if (kind === 'ADJUSTMENT' && amount === 0) throw new BillingError('An adjustment can’t be zero.');
  const reference = String(b.reference ?? '').trim().slice(0, 120) || null;
  const note = String(b.note ?? '').trim().slice(0, 500) || null;
  if (kind === 'ADJUSTMENT' && (note?.length ?? 0) < 3) throw new BillingError('Say why the wallet is adjusted.');
  const statementId = b.statementId == null || b.statementId === '' ? null : Number(b.statementId);
  if (statementId != null && (!Number.isSafeInteger(statementId) || statementId <= 0 || kind !== 'RECEIPT')) throw new BillingError('Only a payment received can be against a statement.');
  try {
    return await withUserWrite(user.id, async (q) => {
      const [r] = await q<{ id: number }>(
        `INSERT INTO iex_wallet_entry (plant_id, kind, entry_date, amount, reference, note, statement_id, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, app_user_id()) RETURNING id`, [plantId, kind, date, (amount / 100).toFixed(2), reference, note, statementId]);
      return { id: Number(r!.id) };
    });
  } catch (e) {
    const x = e as { constraint?: string };
    if (x.constraint === 'iex_wallet_one_opening') throw new BillingError('There is already an opening balance. Void it first to set a new one.', 409);
    throw fromDb(e) ?? e;
  }
}

export async function voidWalletEntry(user: SessionUser, id: number, reason: string) {
  const why = reason.trim().slice(0, 500);
  if (why.length < 3) throw new BillingError('Say why it is voided.');
  try {
    return await withUserWrite(user.id, async (q) => {
      const r = await q(`UPDATE iex_wallet_entry SET voided_at = now(), void_reason = $2 WHERE id = $1 AND voided_at IS NULL RETURNING id`, [id, why]);
      if (!r.length) throw new BillingError('That entry is already voided, or you can’t change it.', 409);
      return { id };
    });
  } catch (e) {
    if (e instanceof BillingError) throw e;
    throw fromDb(e) ?? e;
  }
}
