// The Overview's OA day slider: the days of the current month so far, and which of them get a tick label. Pure, so the
// node:test suite can load it.

/**
 * The days of the current month so far, 'YYYY-MM-DD', oldest first: the day slider's points. `today` is the IST date.
 * Days after today aren't listed, since no meter data exists for them yet.
 */
export function dayPoints(today: string): string[] {
  const ym = today.slice(0, 7);
  const d = Number(today.slice(8, 10));
  return Array.from({ length: d }, (_, k) => `${ym}-${String(k + 1).padStart(2, '0')}`);
}

/** Whether a day's tick gets a number: every day up to 16, then every fifth day and the last one. */
export function showDayTick(n: number, i: number): boolean {
  return n <= 16 || i % 5 === 0 || i === n - 1;
}
