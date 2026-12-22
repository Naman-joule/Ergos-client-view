// The day-ahead price for each block: ergOS's forecast, with a low and a high from how far it has been out. Pure.
import { groupBy, quantile } from './stats.ts';
import type { ActualPrice, PriceRow } from './types.ts';

export interface BlockPrice { p10: number; p50: number; p90: number }      // ₹/kWh
export interface PriceBook { get: (date: string, block: number) => BlockPrice | null; source: string; days: number; latest: string | null }

export function priceBook(forecast: readonly PriceRow[], actual: readonly ActualPrice[], days: readonly string[]): PriceBook {
  const act = new Map(actual.map((a) => [`${a.date}|${a.block}`, a.price]));
  const past = forecast.flatMap((f) => { const a = act.get(`${f.date}|${f.block}`); return a == null ? [] : [{ date: f.date, block: f.block, r: a / Math.max(f.price, 1) }]; });
  const pooled = past.map((p) => p.r);
  const by = groupBy(past, (p) => p.block);
  const band = Array.from({ length: 97 }, (_, b) => { const r = by.get(b)?.map((p) => p.r) ?? pooled; return [quantile(r, 0.1), quantile(r, 0.9)] as const; });
  const want = new Set(days), out = new Map<string, BlockPrice>(), models = new Set<string>(), have = new Set<string>();
  for (const f of forecast) {
    if (!want.has(f.date) || !Number.isFinite(f.price)) continue;
    const p50 = f.price / 1000;
    out.set(`${f.date}|${f.block}`, { p50, p10: p50 * band[f.block]![0], p90: p50 * band[f.block]![1] });
    have.add(f.date);
    if (f.model) models.add(f.model);
  }
  return {
    get: (d, b) => out.get(`${d}|${b}`) ?? null,
    source: out.size ? `ergOS day-ahead forecast (${[...models].sort().join(', ') || 'model not named'}); low and high from ${new Set(past.map((p) => p.date)).size} past days` : 'none',
    days: have.size,
    latest: forecast.reduce<string | null>((m, f) => (m == null || f.date > m ? f.date : m), null),
  };
}
