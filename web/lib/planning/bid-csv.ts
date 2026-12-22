// The IEX bid file: one delivery day in the trading portal's price-volume layout (the sample of 21 Dec 2026). Pure.
import { zipSync, strToU8 } from 'fflate';
import { groupBy } from './stats.ts';

export const BID_CSV_HEAD = 'Block,Period,Time,Hour,Buy/Sell,Price,Volume,OCF Opted,Premium/Discount,Max OCF Qty';
export interface BidBlock { block: number; mw: number; maxPrice: number }
const num = (x: number) => String(Number(x.toPrecision(10)));

/** Blocks 1 to 96, price in ₹/MWh and volume in MW at the bid point, 0 and 0 where there is no bid, no carry-forward to the real-time market. No line end after the last row, as in the sample. */
export function bidCsv(day: readonly BidBlock[]): string {
  const d = [...day].sort((a, b) => a.block - b.block);
  if (d.length !== 96 || d.some((b, i) => b.block !== i + 1)) throw new Error('a bid file needs blocks 1 to 96, once each');
  return [BID_CSV_HEAD, ...d.map((b) => {
    const mw = Math.round(b.mw * 1000) / 1000, price = mw > 0 ? b.maxPrice : 0;
    if (!Number.isFinite(mw) || !Number.isFinite(price) || mw < 0 || (mw > 0 && price <= 0)) throw new Error(`block ${b.block}: a bid needs a price and a volume`);
    const m = (b.block - 1) * 15, h = Math.floor(m / 60), at = `${String(h).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    return `${b.block},${at},${at},${h},B,${num(price)},${num(mw)},N,0,0`;
  })].join('\n');
}

/** One file per day the plan bids (in a revision, only the days it plans again). The files carry the portal's own name, which has no plant in it, so they sit in a folder that does. */
export function bidZip(plan: { plant: string; month: string; from: string | null; blocks: readonly (BidBlock & { date: string; kept: boolean })[] }): Uint8Array {
  const folder = `${plan.plant}_${plan.month}${plan.from ? `_from_${plan.from.slice(8)}` : ''}`;
  return zipSync(Object.fromEntries([...groupBy(plan.blocks.filter((b) => !b.kept), (b) => b.date)].sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([d, g]) => [`${folder}/price-volume-graph-${d}.csv`, strToU8(bidCsv(g))])));
}
