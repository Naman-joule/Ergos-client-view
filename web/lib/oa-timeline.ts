// The Overview's OA day slider: the days of the current month, and which of them get a tick label. Pure, so the
// node:test suite can load it.

/** Days in a month, 'YYYY-MM' (the month's last day number). */
export function daysInMonth(ym: string): number {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/**
 * Every day of the current month, 'YYYY-MM-DD', oldest first: the day slider's points. `today` is the IST date. Days
 * after today are listed too: they show the month's figures as of today, since no meter data exists for them yet.
 */
export function dayPoints(today: string): string[] {
  const ym = today.slice(0, 7);
  return Array.from({ length: daysInMonth(ym) }, (_, k) => `${ym}-${String(k + 1).padStart(2, '0')}`);
}

/** Whether a day's tick gets a number: every day up to 16, then every fifth day and the last one. */
export function showDayTick(n: number, i: number): boolean {
  return n <= 16 || i % 5 === 0 || i === n - 1;
}

/**
 * The demand per block over the days still to come: what's been metered, plus the metered daily average (per block)
 * for each of `ahead` days. `basis` is the meter the average is taken from (its demand over `withData` days with
 * data). With no basis, or no days ahead, the metered demand stands.
 */
export function projectedDemand(metered: number[], basis: { demandByBlock: number[]; withData: number } | null, ahead: number): number[] {
  if (!basis || basis.withData <= 0 || ahead <= 0) return metered;
  return metered.map((v, b) => v + ((basis.demandByBlock[b] ?? 0) / basis.withData) * ahead);
}
