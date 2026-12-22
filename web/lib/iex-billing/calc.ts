// IEX billing's sums and names, with no database and no IEX: the statement's daily rows, the advance suggestion and the
// month's traded days. Money is whole paise. Pure, so node:test can load it.
import type { Paise } from './money.ts';

/** A day of the plant's IEX trading in one market, as synced from IEX's report (iex_dor_day). */
export interface TradedDay { date: string; market: string; mwh: number; amount: Paise; statementId: number | null }

/** The issuer of every statement and email. */
export const ISSUER = 'Aayuda Energy Ventures LLP';

/** Plants IEX billing is switched on for, with the names the statement and the email use. */
export const BILLING_PLANTS = new Map<number, { client: string; site: string }>([
  [7, { client: 'Haldiram Snacks Pvt. Ltd.', site: 'A65' }],
  [13, { client: 'Bharatiyam Beverages Pvt. Ltd.', site: 'Campa, Muzaffarnagar' }],
]);

/** One report's row in the statement: IEX's figures turned into what the plant pays (a plus is money owed). */
export interface StatementRow {
  annexure: number; date: string; market: string; kwh: number;
  energy: Paise; charges: Paise; gst: Paise; total: Paise;
}
/** IEX's day as the statement needs it (signs as IEX gives them: a minus is money paid). */
export interface ReportFigures {
  date: string; market: string; buyMwh: number; sellMwh: number; fundsPayinPayout: number;
  charges: { value: number }[]; fees: number; gst: { value: number }[]; total: number;
}
const pz = (rupees: number) => Math.round(rupees * 100);
/** The statement's rows, in the order given (the PDF's annexure order). Energy + charges + GST = total, to the paisa. */
export function statementRows(days: ReportFigures[]): StatementRow[] {
  return days.map((d, i) => {
    const total = -pz(d.total), energy = -pz(d.fundsPayinPayout), gst = -d.gst.reduce((s, g) => s + pz(g.value), 0);
    return {
      annexure: i + 1, date: d.date, market: d.market, kwh: Math.round((d.buyMwh - d.sellMwh) * 1_000_000) / 1000,
      energy, gst, charges: total - energy - gst, total,
    };
  });
}
export function statementTotals(rows: StatementRow[]) {
  const t = { kwh: 0, energy: 0, charges: 0, gst: 0, total: 0 };
  for (const r of rows) { t.kwh += r.kwh; t.energy += r.energy; t.charges += r.charges; t.gst += r.gst; t.total += r.total; }
  t.kwh = Math.round(t.kwh * 1000) / 1000;
  return t;
}
/** '2 Oct 2026 – 28 Oct 2026'; short: '2–28 October 2026'; long: '2 October 2026 – 28 October 2026' */
export function periodText(from: string, to: string, short = false, long = false): string {
  const LONG_ = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  if (long) { const t = (d: string) => `${Number(d.slice(8))} ${LONG_[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`; return from === to ? t(from) : `${t(from)} – ${t(to)}`; }
  if (!short) return from === to ? dayText(from) : `${dayText(from)} – ${dayText(to)}`;
  const LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const [fy, fm, fd] = [from.slice(0, 4), Number(from.slice(5, 7)), Number(from.slice(8))];
  const [ty, tm, td] = [to.slice(0, 4), Number(to.slice(5, 7)), Number(to.slice(8))];
  if (from === to) return `${td} ${LONG[tm - 1]} ${ty}`;
  if (fy === ty && fm === tm) return `${fd}–${td} ${LONG[tm - 1]} ${ty}`;
  if (fy === ty) return `${fd} ${LONG[fm - 1]} – ${td} ${LONG[tm - 1]} ${ty}`;
  return `${fd} ${LONG[fm - 1]} ${fy} – ${td} ${LONG[tm - 1]} ${ty}`;
}
/** '2026-10-02' → '02-Oct-2026', as IEX writes dates */
export const iexDayText = (iso: string) => (/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso.slice(8)}-${MON[Number(iso.slice(5, 7)) - 1]}-${iso.slice(0, 4)}` : iso);

export function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** Days from a to b, both counted: 1 Dec–7 Dec → 7. */
export const daysIn = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;

/** A day counts as traded when IEX's report has an amount or energy for it (IEX also sends empty reports). */
export const isTraded = (amount: Paise, mwh: number) => amount !== 0 || mwh !== 0;

/**
 * What to ask in advance: the average daily IEX total of the last `lookback` traded dates (a date's markets added
 * together), times the days to come, rounded up to the next rupee. Null when there is no trading to go on.
 */
export function advanceSuggestion(history: { date: string; amount: Paise }[], days: number, lookback = 30):
  null | { perDay: Paise; dates: number; from: string; to: string; days: number; amount: Paise; basis: string } {
  const byDate = new Map<string, Paise>();
  for (const h of history) byDate.set(h.date, (byDate.get(h.date) ?? 0) + h.amount);
  const recent = [...byDate.entries()].filter(([, a]) => a > 0).sort(([a], [b]) => a.localeCompare(b)).slice(-lookback);
  if (!recent.length || days < 1) return null;
  const total = recent.reduce((s, [, a]) => s + a, 0);
  const perDay = Math.round(total / recent.length);
  const amount = Math.ceil((perDay * days) / 100) * 100;
  const from = recent[0]![0], to = recent[recent.length - 1]![0];
  return { perDay, dates: recent.length, from, to, days, amount,
    basis: `Average IEX obligation of the last ${recent.length} traded days (${dayText(from)} to ${dayText(to)}), ${rupees(perDay)} a day, × ${days} days` };
}

/** The month's calendar: every date, with its traded markets (or none). */
export function monthDays(month: string, days: TradedDay[]): { date: string; markets: TradedDay[] }[] {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const out: { date: string; markets: TradedDay[] }[] = [];
  for (let d = 1; d <= n; d++) {
    const date = `${month}-${String(d).padStart(2, '0')}`;
    out.push({ date, markets: days.filter((x) => x.date === date) });
  }
  return out;
}

const MARKET_ORDER = ['DAM', 'RTM', 'GDAM'];
/** Date order, and DAM, RTM, GDAM within a date: the order the reports follow in the PDF. */
export const byDateMarket = <T extends { date: string; market: string }>(a: T, b: T) =>
  a.date.localeCompare(b.date) || (MARKET_ORDER.indexOf(a.market) + 99 * Number(!MARKET_ORDER.includes(a.market))) - (MARKET_ORDER.indexOf(b.market) + 99 * Number(!MARKET_ORDER.includes(b.market))) || a.market.localeCompare(b.market);

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** '2026-11-08' → '8 Nov 2026' */
export const dayText = (iso: string) => `${Number(iso.slice(8))} ${MON[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

function rupees(p: Paise): string {
  const r = Math.round(p / 100);
  const s = String(Math.abs(r)), last3 = s.slice(-3), rest = s.slice(0, -3);
  return `₹${r < 0 ? '-' : ''}${rest ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},` : ''}${last3}`;
}
