// Which blocks to buy, how much and up to what price. Pure.
//
// Settlement is per ToD bucket over the month, never per 15-minute block: a block may buy more than it uses. Energy bought
// in month M is set off in the bill for month M+1, on that bill's ToD hours. The bill first drops what is above the bucket's
// own consumption in M, then sets the rest off against M+1's. So:
//   bucket cap   IEX at the meter in a bucket ≤ (1 − quantity buffer) × the lower of its consumption in M and in M+1, less
//                its OA solar, which settles in the same bill.
//   max price    landed cost ≤ (1 − price margin) × the grid tariff avoided. The forecast only decides which blocks are
//                expected to clear, never the price paid.
//   block cap    the lower of the NOC and the contract demand, at the bid point: never exceeded.
//   order        in each bucket, blocks in rising forecast price, each up to the block cap, until the bucket cap: the most
//                grid replaced at the least cost.
import { groupBy, sum } from './stats.ts';
import { BLOCK_KWH_PER_MW, MIN_BID_MW, MW_TICK, PRICE_CAP_RS_MWH } from './types.ts';
import type { PlanBucket } from './types.ts';

export interface OptBlock {
  date: string; block: number; bucket: string; loadKwh: number; solarKwh: number; avoided: number;
  p10: number | null; p50: number | null; p90: number | null; canBid: boolean;
  kept?: { mw: number; price: number } | null;       // a revision's earlier days: these bids stand
}
export interface OptResult { mw: number; maxPrice: number; savingsP10: number; savingsP50: number; savingsP90: number; landed: number | null; gated: boolean }
export interface OptTerms { blockCapMw: number; lossFactor: number; perKwh: number; perDay: number; quantityBuffer: number; priceMargin: number; minDaySavings: number }

const tick = (mw: number) => Math.floor(mw / MW_TICK + 1e-9) * MW_TICK;

/** ₹ per block if prices come in at `price`: a bid clears at or under its max price; the day's fixed charges are shared over what cleared. */
function savings(b: readonly OptBlock[], mw: readonly number[], maxPrice: readonly number[], t: OptTerms, price: 'p10' | 'p50' | 'p90'): number[] {
  const cleared = b.map((r, i) => { const p = r[price]; return mw[i]! > 0 && p != null && p * 1000 <= maxPrice[i]! ? mw[i]! * BLOCK_KWH_PER_MW : 0; });
  const day = new Map<string, number>();
  b.forEach((r, i) => day.set(r.date, (day.get(r.date) ?? 0) + cleared[i]!));
  return b.map((r, i) => {
    const c = cleared[i]!;
    return c > 0 ? c * t.lossFactor * r.avoided - c * (r[price]! + t.perKwh) - (t.perDay * c) / day.get(r.date)! : 0;
  });
}

export function optimise(b: readonly OptBlock[], t: OptTerms, settleLoad: Record<string, number>): { rows: OptResult[]; buckets: PlanBucket[] } {
  const { lossFactor: lf } = t;
  const maxPrice = b.map((r) => (r.kept ? r.kept.price : Math.floor(Math.min(Math.max(((1 - t.priceMargin) * r.avoided * lf - t.perKwh) * 1000, 0), PRICE_CAP_RS_MWH))));
  const keptMw = b.map((r) => r.kept?.mw ?? 0);
  const idx = b.map((_, i) => i), by = new Map([...groupBy(idx, (i) => b[i]!.bucket)].sort(([a], [c]) => (a < c ? -1 : 1)));
  const buckets: PlanBucket[] = [...by].map(([bucket, is]) => {
    const settleKwh = settleLoad[bucket];
    if (settleKwh == null) throw new Error('the settlement month has no consumption for some ToD buckets');
    const loadKwh = sum(is.map((i) => b[i]!.loadKwh)), solarKwh = sum(is.map((i) => b[i]!.solarKwh));
    return { bucket, loadKwh, settleKwh, solarKwh, capKwh: Math.max((1 - t.quantityBuffer) * Math.min(loadKwh, settleKwh) - solarKwh, 0),
      keptKwh: sum(is.map((i) => keptMw[i]! * BLOCK_KWH_PER_MW * lf)), plannedKwh: 0, headroomKwh: 0, replacedPct: null, gridKwh: 0 };
  });
  const cap = tick(t.blockCapMw);
  const candidate = b.map((r, i) => !r.kept && r.canBid && r.p50 != null && r.p50 * 1000 <= maxPrice[i]! && maxPrice[i]! > 0);
  const gated = new Set<string>(), keptDays = new Set(b.filter((r) => r.kept).map((r) => r.date));
  let mw = keptMw;
  for (let round = 0; round < 6; round++) {
    mw = [...keptMw];
    if (cap >= MIN_BID_MW - 1e-9) {
      for (const k of buckets) {
        let rem = Math.max(k.capKwh - k.keptKwh, 0);
        const order = by.get(k.bucket)!.filter((i) => candidate[i] && !gated.has(b[i]!.date))
          .sort((i, j) => b[i]!.p50! - b[j]!.p50! || (b[i]!.date < b[j]!.date ? -1 : b[i]!.date > b[j]!.date ? 1 : b[i]!.block - b[j]!.block));
        for (const i of order) {
          const q = Math.min(cap, tick(rem / lf / BLOCK_KWH_PER_MW));
          if (q < MIN_BID_MW - 1e-9) break;
          mw[i] = Math.round(q * 10) / 10;
          rem -= q * BLOCK_KWH_PER_MW * lf;
        }
      }
    }
    // a day that saves less than the minimum is not worth buying on; its energy goes to other days
    const s = savings(b, mw, maxPrice, t, 'p50'), day = new Map<string, { s: number; has: boolean }>();
    b.forEach((r, i) => { const d = day.get(r.date) ?? { s: 0, has: false }; d.s += s[i]!; d.has ||= mw[i]! > 0; day.set(r.date, d); });
    const bad = [...day].filter(([d, v]) => v.has && v.s < t.minDaySavings && !gated.has(d) && !keptDays.has(d)).map(([d]) => d);
    if (!bad.length) break;
    bad.forEach((d) => gated.add(d));
  }
  const s50 = savings(b, mw, maxPrice, t, 'p50'), s10 = savings(b, mw, maxPrice, t, 'p10'), s90 = savings(b, mw, maxPrice, t, 'p90');
  const vol = new Map<string, number>();
  b.forEach((r, i) => vol.set(r.date, (vol.get(r.date) ?? 0) + mw[i]! * BLOCK_KWH_PER_MW));
  const rows = b.map((r, i) => ({ mw: mw[i]!, maxPrice: maxPrice[i]!, savingsP50: s50[i]!, savingsP10: s10[i]!, savingsP90: s90[i]!, gated: gated.has(r.date),
    landed: mw[i]! > 0 && r.p50 != null ? (r.p50 + t.perKwh + t.perDay / vol.get(r.date)!) / lf : null }));
  for (const k of buckets) {
    k.plannedKwh = sum(by.get(k.bucket)!.map((i) => mw[i]! * BLOCK_KWH_PER_MW * lf));
    k.headroomKwh = k.capKwh - k.plannedKwh;
    k.replacedPct = k.settleKwh > 0 ? k.plannedKwh / k.settleKwh : null;
    k.gridKwh = Math.max(k.settleKwh - k.plannedKwh - k.solarKwh, 0);
  }
  return { rows, buckets };
}
