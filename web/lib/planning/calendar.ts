// Months and days for the plans: 'YYYY-MM' and 'YYYY-MM-DD' strings throughout, IST days. Pure.

export const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
/** Average days in a month: a plant's Normal month over this is its Normal day. */
export const AVG_MONTH_DAYS = 365.25 / 12;

const pad = (n: number) => String(n).padStart(2, '0');

export function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
}
export const nextMonth = (month: string) => shiftMonth(month, 1);

export function monthLength(month: string): number {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}
export const monthDays = (month: string): string[] => Array.from({ length: monthLength(month) }, (_, i) => `${month}-${pad(i + 1)}`);

/** 0 = Monday … 6 = Sunday. */
export const weekday = (date: string): number => (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;

const NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** 'January 2027' */
export const monthName = (month: string) => `${NAMES[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;

/** '09:00-09:15'; the last block ends at 00:00. */
export function blockTime(block: number): string {
  const s = (block - 1) * 15, e = block * 15;
  return `${pad(Math.floor(s / 60))}:${pad(s % 60)}-${pad(Math.floor(e / 60) % 24)}:${pad(e % 60)}`;
}
