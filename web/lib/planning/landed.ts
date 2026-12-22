// What a unit bought on the IEX costs at the plant, from ergOS's savings statements. Pure.
import { leastSquares, median } from './stats.ts';
import type { Landed, PurchaseLine, StatementDay } from './types.ts';

/** Statement days a plant needs before its own costs are used. */
export const MIN_STATEMENT_DAYS = 20;

/**
 * A statement's landed tariff = clearing price + adder, and adder = per-kWh charges + per-day charges ÷ the day's kWh.
 * That tariff leaves the CSS out (its own line on the statement), so it is added here. Fitted on the last `days` days with
 * purchases; the loss factor is delivered ÷ purchased kWh over the same dates.
 */
export function fitLanded(label: string, statement: readonly StatementDay[], purchases: readonly PurchaseLine[], days = 60): Landed {
  const st = statement.filter((s) => s.volumeKwh > 0 && s.adder != null).sort((a, b) => (a.date < b.date ? -1 : 1)).slice(-days);
  if (st.length < 2) throw new Error(`${label}: too few IEX savings statements to work out the landed cost`);
  if (st.some((s) => s.cssRs == null)) throw new Error(`${label}: a savings statement has no CSS`);
  const css = median(st.map((s) => s.cssRs! / s.volumeKwh));
  const [perKwh, perDay] = leastSquares(st.map((s) => [1, 1 / s.volumeKwh]), st.map((s) => s.adder!)) as [number, number];
  const maxError = Math.max(...st.map((s) => Math.abs(s.adder! - perKwh - perDay / s.volumeKwh)));
  const from = st[0]!.date, to = st.at(-1)!.date;
  const lines = purchases.filter((p) => p.cleared > 0 && p.date >= from && p.date <= to);
  const lossFactor = median(lines.map((p) => p.kwh / p.cleared));
  if (!(lossFactor > 0.8 && lossFactor < 0.99)) {
    throw new Error(`${label}: IEX losses of ${((1 - lossFactor) * 100).toFixed(1)}% on ${lines.length} purchase lines are not believable`);
  }
  return {
    perKwh: perKwh + css, cssPerKwh: css, perDay, lossFactor, maxError, days: st.length, from, to,
    source: `ergOS savings statements for ${label}, ${st.length} days, ${from} to ${to}, largest error ₹${maxError.toFixed(4)}/kWh`,
  };
}
