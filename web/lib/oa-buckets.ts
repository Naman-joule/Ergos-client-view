// The Overview's OA buckets. Pure, so the node:test suite can load it.
//
// One bucket per DISCOM ToD window of the consumption month (the bill's TOD-1…n, e.g. 05–11, 11–17, 17–23, 23–05).
// Each is filled with the OA month's energy delivered in that window: IEX first, then solar on top, both after STU
// and wheeling losses (UPSLDC's A and B, as todSettlement takes them). A UPSLDC period goes to the window it overlaps
// most, a tie to the one it starts in (slotForPeriod: the DISCOM's rule, so September's summer periods land in
// October's winter windows). The consumption month's metered consumption over the window's own blocks then draws
// the bucket down, IEX first and then solar (settleAgainst); what the bucket can't cover comes from the grid, and
// what's left in it is excess (or, while the month runs, not used yet).

import {
  STU_LOSS, WHEELING_LOSS, addFigures, periodBlocks, settleAgainst, zeroFigures, type SettlementSlot, type TodSettlement,
} from './settled.ts';
import { slotBlocks, slotForPeriod, type BillTodIn } from './bill-savings.ts';

export interface BucketWindowIn { tod: number; hours: string; name?: string | null }

/** A bill slot's ToD name from its slab: a rebate is off-peak, a surcharge peak, neither normal. */
export const slabName = (slabPct: number | null | undefined) =>
  slabPct == null ? null : slabPct < 0 ? 'Off-peak' : slabPct > 0 ? 'Peak' : 'Normal';
/** Consumption months the DISCOM bills on its winter slabs (October to February). */
export const isWinterBill = (consumptionMonth: string) => { const m = Number(consumptionMonth.slice(5, 7)); return m >= 10 || m <= 2; };
export interface BucketRowIn { time_period: string; inter_state_schedule_mwh: number | null; intra_state_share_mwh: number | null }

export interface OaBucket {
  /** the window's number (the bill's TOD-n), or 0 for "Other": periods that fall in no window */
  tod: number;
  /** "05:00–11:00"; "Other" for the catch-all */
  label: string;
  /** the tariff's ToD name for the window's first block, e.g. "Peak" (null when unknown) */
  name: string | null;
  blocks: number[]; hours: number;
  /** UPSLDC periods poured into it */
  periods: string[];
  /** delivered (after losses), kWh */
  iexKwh: number; solarKwh: number; deliveredKwh: number;
  /** consumption the bucket is set against: metered over the window's blocks (kWh), or, from a read bill, the
   *  window's consumption (kVAh) less OA carried in from the month before, which the bill sets off first */
  demandKwh: number;
  /** OA carried in from the month before and used (bill months only) */
  carriedKwh: number;
  iexUsedKwh: number; solarUsedKwh: number; usedKwh: number;
  /** left in the bucket: excess (IEX first, as the bill splits it) */
  iexLeftKwh: number; solarLeftKwh: number; leftKwh: number;
  /** consumption the bucket couldn't cover */
  gridKwh: number;
  /** used ÷ delivered, 0–1 (null when nothing was delivered) */
  usedShare: number | null;
}

export type OaBucketTotal = Omit<OaBucket, 'tod' | 'label' | 'name' | 'blocks' | 'hours' | 'periods'>;

/** A month's realised figures the buckets price with: IEX and solar cost and units, and each UPSLDC period's grid
 *  cost (its own ToD tariff) and units. */
export interface OaCostsIn {
  iexRs: number; iexKwh: number; solarRs: number; solarKwh: number;
  periods: { label: string; baseKwh: number; gridRs: number | null }[];
  /** the month's IEX landed cost per 15-minute block (index b − 1 is block b, ₹, CSS included): shares the month's
   *  IEX cost out over the windows; null when the purchases aren't known */
  iexByBlock?: number[] | null;
}

/** A window's cost per unit it used (₹): IEX (its share of the month's IEX cost), solar and grid; null where it isn't priced. */
export interface OaBucketCost { iex: number | null; iexRs: number | null; solar: number | null; grid: number | null }

export function oaCostsIn(sv: {
  iexTotalRs: number; iexSettledKwh: number; solarCostRs: number; solarKwh: number;
  periods: { label: string; baseKwh: number; finalGridCostRs: number | null }[];
}, iexByBlock?: number[] | null): OaCostsIn {
  return {
    iexRs: sv.iexTotalRs, iexKwh: sv.iexSettledKwh, solarRs: sv.solarCostRs, solarKwh: sv.solarKwh,
    periods: sv.periods.map((p) => ({ label: p.label, baseKwh: p.baseKwh, gridRs: p.finalGridCostRs })),
    iexByBlock: iexByBlock ?? null,
  };
}

/**
 * The IEX cost of the periods a window holds: the month's IEX cost (CSS included) shared over the windows in
 * proportion to the landed cost of their 15-minute blocks. Null without the block figures.
 */
export function windowIexRs(c: OaCostsIn, periods: string[]): number | null {
  const byBlock = c.iexByBlock;
  if (!byBlock?.length) return null;
  const total = byBlock.reduce((a, v) => a + v, 0);
  if (total <= 0) return null;
  const mine = periods.flatMap((p) => periodBlocks(p)).reduce((a, b) => a + (byBlock[b - 1] ?? 0), 0);
  return c.iexRs * (mine / total);
}

/**
 * A window's cost per unit bought in it. IEX: the window's IEX cost over the IEX bought in the window (its stored
 * IEX), so each window has its own rate. Solar: the month's solar cost over its solar units, the same in every window
 * since solar has one rate. Grid: the grid cost of the periods the window holds over their units (each period at its
 * own ToD tariff).
 */
export function oaBucketCost(c: OaCostsIn, periods: string[], bought: { iex: number; solar: number }): OaBucketCost {
  const per = (rs: number, kwh: number) => (kwh > 0 ? rs / kwh : null);
  const mine = c.periods.filter((p) => periods.includes(p.label));
  const gridRs = mine.length && mine.every((p) => p.gridRs != null) ? mine.reduce((a, p) => a + p.gridRs!, 0) : null;
  const baseKwh = mine.reduce((a, p) => a + p.baseKwh, 0);
  const iexRs = windowIexRs(c, periods);
  return {
    iex: iexRs == null ? null : per(iexRs, bought.iex), iexRs,
    solar: per(c.solarRs, c.solarKwh),
    grid: gridRs == null ? null : per(gridRs, baseKwh),
  };
}

const num = (v: number | null | undefined) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const hh = (block: number) => `${String(Math.floor((block - 1) / 4)).padStart(2, '0')}:${String(((block - 1) % 4) * 15).padStart(2, '0')}`;
const endOf = (block: number) => (block === 96 ? '24:00' : hh(block + 1));

/** "05 to 11" → "05:00–11:00" (from its blocks, so "5 hrs to 11 hrs" reads the same). */
export function windowLabel(hours: string): string {
  const b = slotBlocks(hours);
  return b.length ? `${hh(b[0]!)}–${endOf(b[b.length - 1]!)}` : hours;
}

function bucketOf(tod: number, label: string, name: string | null, blocks: number[], periods: string[],
  iexKwh: number, solarKwh: number, demandKwh: number, carriedKwh = 0): OaBucket {
  const s = settleAgainst(iexKwh, solarKwh, demandKwh);
  const deliveredKwh = iexKwh + solarKwh;
  const usedKwh = s.iexUsedKwh + s.solarUsedKwh;
  return {
    tod, label, name, blocks, hours: blocks.length / 4, periods,
    iexKwh, solarKwh, deliveredKwh, demandKwh, carriedKwh,
    iexUsedKwh: s.iexUsedKwh, solarUsedKwh: s.solarUsedKwh, usedKwh,
    iexLeftKwh: s.excessIexKwh, solarLeftKwh: s.excessSolarKwh, leftKwh: s.excessKwh,
    gridKwh: s.gridKwh, usedShare: deliveredKwh > 0 ? usedKwh / deliveredKwh : null,
  };
}

/**
 * The buckets, in the windows' order, and their sums. `demandByBlock[i]` is block i + 1's metered kWh summed over
 * the consumption month; `nameOfBlock` gives a block's ToD name for the label.
 */
export function oaBuckets({ windows, rows, demandByBlock, nameOfBlock, stu = STU_LOSS, wheeling = WHEELING_LOSS }: {
  windows: BucketWindowIn[]; rows: BucketRowIn[]; demandByBlock: number[];
  nameOfBlock?: (block: number) => string | null; stu?: number; wheeling?: number;
}): { buckets: OaBucket[]; total: OaBucketTotal } {
  const k = (1 - stu) * (1 - wheeling) * 1000;
  const wins = windows.filter((w) => slotBlocks(w.hours).length);
  const fill = new Map<number, { iex: number; solar: number; periods: string[] }>();
  for (const r of rows) {
    if (!periodBlocks(r.time_period).length) continue;
    const tod = slotForPeriod(r.time_period, wins) ?? 0;
    const f = fill.get(tod) ?? { iex: 0, solar: 0, periods: [] };
    f.iex += num(r.inter_state_schedule_mwh) * k;
    f.solar += num(r.intra_state_share_mwh) * k;
    f.periods.push(r.time_period);
    fill.set(tod, f);
  }
  const demandOver = (blocks: number[]) => blocks.reduce((a, b) => a + num(demandByBlock[b - 1]), 0);

  const buckets = wins.map((w) => {
    const blocks = slotBlocks(w.hours);
    const f = fill.get(w.tod) ?? { iex: 0, solar: 0, periods: [] };
    return bucketOf(w.tod, windowLabel(w.hours), w.name ?? nameOfBlock?.(blocks[0]!) ?? null, blocks, f.periods, f.iex, f.solar, demandOver(blocks));
  });
  // periods in no window: kept, so no energy goes missing; consumption outside every window is theirs to draw on
  const other = fill.get(0);
  if (other) {
    const covered = new Set(buckets.flatMap((b) => b.blocks));
    const blocks = Array.from({ length: 96 }, (_, i) => i + 1).filter((b) => !covered.has(b));
    buckets.push(bucketOf(0, 'Other', null, blocks, other.periods, other.iex, other.solar, demandOver(blocks)));
  }

  return { buckets, total: totalOf(buckets) };
}

/**
 * A settlement (todSettlement) regrouped into the bill's ToD windows, the same way oaBuckets fills them: each UPSLDC
 * period goes to the window it overlaps most, and each window nets its settled units against the consumption over its
 * own hours, IEX first. Two windows with one ToD name (05–11 and 11–17, both Normal) settle apart, as on the bill.
 * The figures equal oaBuckets'. With no usable windows the settlement comes back as it was.
 */
export function windowSettlement(base: TodSettlement, { windows, demandByBlock, nameOfBlock }: {
  windows: BucketWindowIn[]; demandByBlock: number[]; nameOfBlock?: (block: number) => string | null;
}): TodSettlement {
  const wins = windows.map((w) => ({ ...w, blocks: slotBlocks(w.hours) })).filter((w) => w.blocks.length);
  if (!wins.length) return base;
  const slotsBy = new Map<number, SettlementSlot>(wins.map((w) => [w.tod, {
    ...zeroFigures(), slot: windowLabel(w.hours), name: w.name ?? nameOfBlock?.(w.blocks[0]!) ?? null,
    blocks: w.blocks, hours: w.blocks.length / 4, periods: [],
  }]));
  const covered = new Set(wins.flatMap((w) => w.blocks));
  const periods = base.periods.map((p) => {
    const tod = slotForPeriod(p.label, wins) ?? 0;
    let s = slotsBy.get(tod);
    if (!s) {
      const blocks = Array.from({ length: 96 }, (_, i) => i + 1).filter((b) => !covered.has(b));
      s = { ...zeroFigures(), slot: 'other', name: null, blocks, hours: blocks.length / 4, periods: [] };
      slotsBy.set(tod, s);
    }
    addFigures(s, p); s.periods.push(p.label);
    const own = new Set(s.blocks);
    return { ...p, slot: s.slot, tod: s.slot === 'other' ? '' : s.slot, mixed: p.blocks.some((b) => !own.has(b)) };
  });
  const slots = [...slotsBy.values()].map((s) => {
    const demandKwh = s.blocks!.reduce((a, b) => a + num(demandByBlock[b - 1]), 0);
    return { ...s, demandKwh, ...settleAgainst(s.iexKwh, s.solarKwh, demandKwh) };
  });
  const total = zeroFigures();
  for (const s of slots) addFigures(total, s);
  return { periods, slots, total, pf: base.pf };
}

function totalOf(buckets: OaBucket[]): OaBucketTotal {
  const total: OaBucketTotal = {
    iexKwh: 0, solarKwh: 0, deliveredKwh: 0, demandKwh: 0, carriedKwh: 0, iexUsedKwh: 0, solarUsedKwh: 0, usedKwh: 0,
    iexLeftKwh: 0, solarLeftKwh: 0, leftKwh: 0, gridKwh: 0, usedShare: null,
  };
  for (const b of buckets) {
    for (const key of ['iexKwh', 'solarKwh', 'deliveredKwh', 'demandKwh', 'carriedKwh', 'iexUsedKwh', 'solarUsedKwh', 'usedKwh',
      'iexLeftKwh', 'solarLeftKwh', 'leftKwh', 'gridKwh'] as const) total[key] += b[key];
  }
  total.usedShare = total.deliveredKwh > 0 ? total.usedKwh / total.deliveredKwh : null;
  return total;
}

/**
 * The buckets from a read DISCOM bill, in kVAh as the bill settles them: each of the bill's ToD windows filled with
 * A (IEX) and B (solar) of the UPSLDC periods it takes × (1 − STU) × (1 − the bill's line loss) ÷ its PF, set against
 * the window's consumption less the OA carried in from the month before (set off first). The grid left is the
 * bill's billable units (bill-savings checks the two agree).
 */
export function billBuckets({ tod, rows, lineLossPct, pf, stu = STU_LOSS, nameOfBlock }: {
  tod: BillTodIn[]; rows: BucketRowIn[]; lineLossPct: number | null; pf: number | null; stu?: number;
  nameOfBlock?: (block: number) => string | null;
}): { buckets: OaBucket[]; total: OaBucketTotal } {
  const k = ((1 - stu) * (1 - num(lineLossPct) / 100) * 1000) / (pf && pf > 0 ? pf : 1);
  const wins = [...tod].filter((t) => t.hours && slotBlocks(t.hours).length).sort((a, b) => a.tod - b.tod)
    .map((t) => ({ tod: t.tod, hours: t.hours! }));
  const fill = new Map<number, { iex: number; solar: number; periods: string[] }>();
  for (const r of rows) {
    if (!periodBlocks(r.time_period).length) continue;
    const t = slotForPeriod(r.time_period, wins) ?? 0;
    const f = fill.get(t) ?? { iex: 0, solar: 0, periods: [] };
    f.iex += num(r.inter_state_schedule_mwh) * k; f.solar += num(r.intra_state_share_mwh) * k; f.periods.push(r.time_period);
    fill.set(t, f);
  }
  const buckets = wins.map((w) => {
    const t = tod.find((x) => x.tod === w.tod)!;
    const blocks = slotBlocks(w.hours);
    const f = fill.get(w.tod) ?? { iex: 0, solar: 0, periods: [] };
    const consumption = num(t.consumption_kvah);
    const carried = Math.min(num(t.extra_prev_kvah), consumption);
    return bucketOf(w.tod, windowLabel(w.hours), slabName(t.slab_pct) ?? nameOfBlock?.(blocks[0]!) ?? null, blocks, f.periods,
      f.iex, f.solar, consumption - carried, carried);
  });
  const other = fill.get(0);
  if (other) buckets.push(bucketOf(0, 'Other', null, [], other.periods, other.iex, other.solar, 0));
  return { buckets, total: totalOf(buckets) };
}

/** The DISCOM's ToD windows by season (PVVNL, from the bills read so far): consumption months October to February
 *  use the winter windows, March to September the summer ones. */
export const UP_TOD_WINDOWS = {
  winter: ['05 to 11', '11 to 17', '17 to 23', '23 to 05'],
  summer: ['05 to 10', '10 to 19', '19 to 03', '03 to 05'],
} as const;
export const upWindowsFor = (consumptionMonth: string): BucketWindowIn[] => {
  return UP_TOD_WINDOWS[isWinterBill(consumptionMonth) ? 'winter' : 'summer'].map((hours, i) => ({ tod: i + 1, hours }));
};

const UP_WINTER_BLOCKS = UP_TOD_WINDOWS.winter.map((h) => slotBlocks(h).join(','));

/**
 * Some UP DISCOM (PVVNL) summer bills (March–September) misprint winter slot hours ("05 to 11", "11 to 17",
 * "17 to 23", "23 to 05") on TOD-1..4 even though the bill settles against summer periods ("05 to 10",
 * "10 to 19", "19 to 03", "03 to 05"). Replace those winter labels with UP's summer windows when detected.
 */
export function fixBillTodHours<T extends { tod: number; hours: string | null }>(
  consumptionMonth: string,
  rows: readonly T[],
  isUp: boolean,
): T[] {
  if (!isUp || isWinterBill(consumptionMonth) || rows.length !== 4) return [...rows];
  const sorted = [...rows].sort((a, b) => a.tod - b.tod);
  const matchesWinter = sorted.every((r, i) =>
    r.tod === i + 1 && r.hours != null && slotBlocks(r.hours).join(',') === UP_WINTER_BLOCKS[i],
  );
  if (!matchesWinter) return [...rows];
  return sorted.map((r, i) => ({ ...r, hours: UP_TOD_WINDOWS.summer[i]! }));
}

/** Windows from UPSLDC periods ("5 hrs to 11 hrs"), in the day's order from 05:00. */
export function windowsFromPeriods(periods: string[]): BucketWindowIn[] {
  const start = (p: string) => ((periodBlocks(p)[0] ?? 1) - 21 + 96) % 96;
  return [...new Set(periods)].filter((p) => periodBlocks(p).length).sort((a, b) => start(a) - start(b))
    .map((hours, i) => ({ tod: i + 1, hours }));
}

/**
 * The last day of a month whose meter counts toward its buckets: the month's end, or today while it runs, or the day an
 * as-of view asks for (never past either of those).
 */
export function meterEnd(monthEnd: string, today: string, asOf?: string): string {
  const to = monthEnd > today ? today : monthEnd;
  return asOf && asOf < to ? asOf : to;
}

/** Which OA sources a plant has, over all its months: IEX (UPSLDC's A) and solar (B). */
export type OaSources = { iex: boolean; solar: boolean };
