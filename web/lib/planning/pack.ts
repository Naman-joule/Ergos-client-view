// A plan's 15-minute lines as columns: a month is about 3,000 blocks of 22 fields, a fifth of the size this way. Used to store a
// locked plan and to send a plan to the page. Pure.
import { monthDays, blockTime } from './calendar.ts';
import type { PlanBlock, PlanResult } from './types.ts';

const NUMBERS = ['loadKwh', 'solarKwh', 'avoided', 'p10', 'p50', 'p90', 'mw', 'maxPrice', 'clearedKwh', 'deliveredKwh', 'landed', 'savingsP50', 'savingsP10', 'savingsP90'] as const;
export interface PackedBlocks { buckets: string[]; n: Record<(typeof NUMBERS)[number], (number | null)[]>; gated: boolean[]; risky: number[] }
export type PackedPlan = Omit<PlanResult, 'blocks'> & { blocks: PackedBlocks };

/** Seven significant figures: finer than a rupee or a watt-hour. Quantities and prices are exact at that length. */
const short = (x: number | null) => (x == null ? null : Number(x.toPrecision(7)));

export function packPlan(r: PlanResult): PackedPlan {
  const day = r.blocks.slice(0, 96);
  return { ...r, blocks: {
    buckets: day.map((b) => b.bucket), gated: r.days.map((d) => d.gated), risky: r.blocks.flatMap((b, i) => (b.mayNotClear ? [i] : [])),
    n: Object.fromEntries(NUMBERS.map((k) => [k, r.blocks.map((b) => short(b[k]))])) as PackedBlocks['n'],
  } };
}

export function unpackPlan(p: PackedPlan): PlanResult {
  const risky = new Set(p.blocks.risky), days = monthDays(p.month);
  const blocks = Array.from({ length: days.length * 96 }, (_, i): PlanBlock => {
    const d = p.days[Math.floor(i / 96)]!, b = i % 96;
    return { date: d.date, block: b + 1, time: blockTime(b + 1), bucket: p.blocks.buckets[b]!, kind: d.kind, kept: d.kept, source: d.source, gated: d.gated, mayNotClear: risky.has(i),
      ...(Object.fromEntries(NUMBERS.map((k) => [k, p.blocks.n[k][i]!])) as Pick<PlanBlock, (typeof NUMBERS)[number]>) };
  });
  return { ...p, blocks };
}
