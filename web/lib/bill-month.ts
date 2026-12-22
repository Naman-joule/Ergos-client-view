// Savings by bill month. IEX power traded in a month is settled in the NEXT month's DISCOM bill, so bill month M
// shows the trades of month M-1, with the grid benchmark re-priced at month M's DISCOM ToD tariff.
//   Realised:  bills already issued, the current month's and earlier (Dec 2026 bill = Nov 2026 trades).
//   Projected: the next bill, not issued yet (Jan 2027 bill = Dec 2026 trades so far).
// Pure, so the node:test suite can load it.
import type { SavingsRow } from './queries/savings';
import { addDays, isYmd } from './time.ts';

export type SavingsView = 'realised' | 'projected';

export interface BillMonth {
  view: SavingsView;
  /** the bill month, 'YYYY-MM' */
  bill: string;
  /** a day in the bill month, for looking up its DISCOM ToD tariff */
  tariffDay: string;
  /** the trades this bill settles: the previous month, up to yesterday while it is still running */
  trade: { from: string; to: string };
  /** true when the trade month isn't over yet, so the bill is still filling up */
  partial: boolean;
  /** true when the URL named the bill (or an old from= date), so the page shouldn't jump to the latest data */
  explicit: boolean;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const isYm = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
const one = (v: unknown) => (Array.isArray(v) ? v[0] : v);

/** 'YYYY-MM' shifted by n months. */
export function addMonths(ym: string, n: number): string {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}

/** "January 2027" */
export function monthLabel(ym: string): string {
  return `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
}

/** "January" */
export function monthName(ym: string): string {
  return MONTHS[Number(ym.slice(5, 7)) - 1]!;
}

/** The bill month whose bill settles trades made on `ymd`. */
export function billOfTrade(ymd: string): string {
  return addMonths(ymd.slice(0, 7), 1);
}

/** The bill month a view shows and the trades it settles. */
export function billFor(view: SavingsView, bill: string, today: string, explicit = false): BillMonth {
  const yesterday = addDays(today, -1);
  const tradeMonth = addMonths(bill, -1);
  const from = `${tradeMonth}-01`;
  const end = addDays(`${bill}-01`, -1);
  const to = end < yesterday ? end : yesterday;
  return { view, bill, tariffDay: `${bill}-01`, trade: { from, to: to < from ? from : to }, partial: end > yesterday, explicit };
}

/**
 * Which bill to show. Projected is always the next bill. Realised reads ?bill=YYYY-MM (an older link's ?from=
 * date maps to the bill that settles it), defaults to the current month's bill and is never later than it.
 */
export function resolveBillMonth(sp: { view?: unknown; bill?: unknown; from?: unknown; [k: string]: unknown }, today: string): BillMonth {
  const current = today.slice(0, 7);
  if (one(sp.view) === 'projected') return billFor('projected', addMonths(current, 1), today);
  const asked = one(sp.bill);
  const from = one(sp.from);
  // a date years ahead would make a bill month past 9999 ("+010000"), which the month arithmetic can't read
  let bill = isYm(asked) ? asked : isYmd(from) && from <= today ? billOfTrade(from) : null;
  const explicit = bill !== null;
  if (!bill || bill > current || bill < '2000-01') bill = current;
  return billFor('realised', bill, today, explicit);
}

export interface DayRates {
  /** cleared-kWh-weighted grid rate on the trade day (₹/kWh) */
  trade: number | null;
  /** the same blocks priced at the bill month's tariff */
  bill: number | null;
}

/**
 * Re-price each day's grid benchmark at the bill month's tariff. ergOS's grid cost is scaled by how the tariff
 * changed for that day's own cleared blocks, and the change in grid cost is added to ergOS's own savings (ergOS's
 * net savings deduct more than the IEX cost, so they aren't simply grid - IEX). When the tariff is unchanged the
 * figures equal ergOS's exactly. Units and IEX landed cost are untouched.
 */
export function repriceRows(rows: SavingsRow[], rates: Map<string, DayRates>): SavingsRow[] {
  return rows.map((r) => {
    const rate = rates.get(r.trade_date);
    const grid = r.grid_total_cost || 0;
    if (!rate || !(r.volume_cleared_kwh > 0) || !(grid > 0) || !(rate.trade && rate.trade > 0) || !(rate.bill && rate.bill > 0)) return r;
    const ratio = rate.bill / rate.trade;
    if (Math.abs(ratio - 1) < 1e-9) return { ...r, repriced: true };
    const g = grid * ratio;
    const savings = (r.net_savings_per_day ?? grid - (r.iex_total_cost || 0)) + (g - grid);
    return {
      ...r,
      grid_total_cost: g,
      avg_grid_tariff: r.avg_grid_tariff != null ? r.avg_grid_tariff * ratio : g / r.volume_cleared_kwh,
      net_savings_per_day: savings,
      percent_below_grid: (savings / g) * 100,
      repriced: true,
    };
  });
}
