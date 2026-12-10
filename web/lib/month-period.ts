// "Month to date" with a choice of month: the current month runs from its 1st to today, an earlier month is
// shown whole. Pure and import-free, so node:test and lib/iex-period.ts can load it directly.

/** 'YYYY-MM' with a real month */
export const isYm = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);

/** 'YYYY-MM' n months later (or earlier, n < 0) */
export function shiftMonth(ym: string, n: number): string {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}

/** last day of the month, 'YYYY-MM-DD' */
export function monthEnd(ym: string): string {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/**
 * The days "Month to date" covers for ?month=. `end` is the last day the view may show (today, usually):
 * its month runs from the 1st to `end`; an earlier month is shown whole. A missing, malformed or later
 * month means `end`'s month.
 */
export function monthToDate(month: unknown, end: string): { month: string; from: string; to: string } {
  const current = end.slice(0, 7);
  const m = isYm(month) && month < current ? month : current;
  return { month: m, from: `${m}-01`, to: m === current ? end : monthEnd(m) };
}

/** Months to offer, newest first: `end`'s month back `count` months, but not before `earliest` ('YYYY-MM-DD'). */
export function monthChoices(end: string, count = 24, earliest?: string | null): string[] {
  const first = earliest ? earliest.slice(0, 7) : null;
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const m = shiftMonth(end.slice(0, 7), -i);
    if (first && m < first) break;
    out.push(m);
  }
  return out;
}
