// The Overview's OA buckets. Pure, so the node:test suite can load it.
//
// One bucket per DISCOM ToD window of the consumption month (the bill's TOD-1…n, e.g. 05–11, 11–17, 17–23, 23–05).
// Each is filled with the OA month's energy delivered in that window: IEX first, then solar on top, both after STU
// and wheeling losses (UPSLDC's A and B, as todSettlement takes them). A UPSLDC period goes to the window it overlaps
// most, a tie to the one it starts in (slotForPeriod: the DISCOM's rule, so September's summer periods land in
// October's winter windows). The consumption month's metered consumption over the window's own blocks then draws
// the bucket down, IEX first and then solar (settleAgainst); what the bucket can't cover comes from the grid, and
// what's left in it is excess (or, while the month runs, not used yet).
//
// The DISCOM's rules (PVVNL OA adjustment bill, e.g. A65's November 2026), applied in every month:
//   1. a window's OA is capped at the window's consumption in the OA month: what's over ("extra purchased OA") lapses;
//   2. the rest (and solar banked in) is set against this month's consumption in the window: IEX, banked, then solar;
//   3. the IEX a window has left is credited to the month's other windows that still draw on the grid, value for value
//      at their ToD rates: units × (1 + slab of the giving window) ÷ (1 + slab of the taking one), so ÷ 0.85 into
//      off-peak and ÷ 1.15 into peak. Same-rate windows take first, then cheaper, then dearer (the rupees are the same
//      either way). Solar stays in its own window: 66 of the first 70 bills read never credit it elsewhere. Only where a
//      read bill prints a window adjusted beyond its own OA, and the units can only be another window's solar (A65
//      Nov 2026, B2 Mar 2026, 155 Oct and Nov 2026), is solar credited, as far as the bill shows;
//   4. solar left in its window is banked into the next month (lib/oa-banking.ts).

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
  /** solar banked in from the month before: its surplus in this window × (1 − 8%); used after IEX, before this
   *  month's solar, and lapses when it isn't used (lib/oa-banking.ts) */
  bankKwh: number;
  /** consumption met in the window: its own IEX, banked and solar, and what other windows credited in (movedInKwh) */
  iexUsedKwh: number; bankUsedKwh: number; solarUsedKwh: number; usedKwh: number;
  /** left in the bucket: excess (IEX first, as the bill splits it); banked solar left lapses */
  iexLeftKwh: number; bankLeftKwh: number; solarLeftKwh: number; leftKwh: number;
  /** this month's solar left, banked into the same window next month: solarLeftKwh × (1 − 8%) */
  bankOutKwh: number;
  /** consumption the bucket couldn't cover */
  gridKwh: number;
  /** the window's ToD slab, % on the Normal rate (Peak +15, Off-peak −15): the rate the move between windows converts at */
  slabPct: number;
  /** the window's consumption in the OA month, the most OA the DISCOM adjusts in it (null when not known: no cap) */
  capKwh: number | null;
  /** OA (IEX and solar, in proportion) over the cap: "extra purchased", not adjusted, lapses */
  overCapKwh: number;
  /** left after this window's own consumption and credited to other windows of the month (this window's units); the
   *  IEX part of it (the rest is solar, or banked solar) */
  movedOutKwh: number; movedOutIexKwh: number;
  /** credited in from other windows' surplus, in this window's units (value for value at the ToD rates): part of usedKwh.
   *  Split by source, so it shows as the IEX or solar it is (banked solar credited counts as solar) */
  movedInKwh: number; movedInIexKwh: number; movedInSolarKwh: number;
  /** used ÷ delivered, 0–1 (null when nothing was delivered) */
  usedShare: number | null;
}

export type OaBucketTotal = Omit<OaBucket, 'tod' | 'label' | 'name' | 'blocks' | 'hours' | 'periods' | 'slabPct' | 'capKwh'>;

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
 * Several plants' realised costs added up, for the buckets of the plants they're summed over. Null unless every one of
 * them has its costs (and there is at least one): a rate from some plants' figures would understate the group's.
 * IEX and solar add up; each period's grid cost adds up under its label (null if any plant's is); each block's IEX cost adds up.
 */
export function sumOaCosts(list: (OaCostsIn | null | undefined)[]): OaCostsIn | null {
  if (!list.length || list.some((c) => !c)) return null;
  const cs = list as OaCostsIn[];
  const periods = new Map<string, { label: string; baseKwh: number; gridRs: number | null }>();
  for (const c of cs) {
    for (const p of c.periods) {
      const s = periods.get(p.label);
      if (!s) { periods.set(p.label, { ...p }); continue; }
      s.baseKwh += p.baseKwh;
      s.gridRs = s.gridRs == null || p.gridRs == null ? null : s.gridRs + p.gridRs;
    }
  }
  let iexByBlock: number[] | null = null;
  if (cs.every((c) => c.iexByBlock?.length)) {
    const n = Math.max(...cs.map((c) => c.iexByBlock!.length));
    iexByBlock = Array.from({ length: n }, (_, b) => cs.reduce((a, c) => a + (c.iexByBlock![b] ?? 0), 0));
  }
  return {
    iexRs: cs.reduce((a, c) => a + c.iexRs, 0), iexKwh: cs.reduce((a, c) => a + c.iexKwh, 0),
    solarRs: cs.reduce((a, c) => a + c.solarRs, 0), solarKwh: cs.reduce((a, c) => a + c.solarKwh, 0),
    periods: [...periods.values()], iexByBlock,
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

/** The banking loss on surplus solar carried into the next month, as a fraction: 8% */
export const BANKING_LOSS = 0.08;

/**
 * A window's consumption met in order: IEX, then solar banked in from the month before, then this month's solar;
 * the grid covers the rest. With nothing banked it is settleAgainst's netting (IEX first, then solar).
 */
export function settle3(iexKwh: number, bankKwh: number, solarKwh: number, demandKwh: number) {
  let rest = Math.max(0, demandKwh);
  const iexUsedKwh = Math.min(iexKwh, rest); rest -= iexUsedKwh;
  const bankUsedKwh = Math.min(bankKwh, rest); rest -= bankUsedKwh;
  const solarUsedKwh = Math.min(solarKwh, rest); rest -= solarUsedKwh;
  return {
    iexUsedKwh, bankUsedKwh, solarUsedKwh, gridKwh: rest,
    iexLeftKwh: iexKwh - iexUsedKwh, bankLeftKwh: bankKwh - bankUsedKwh, solarLeftKwh: solarKwh - solarUsedKwh,
  };
}
const hh = (block: number) => `${String(Math.floor((block - 1) / 4)).padStart(2, '0')}:${String(((block - 1) % 4) * 15).padStart(2, '0')}`;
const endOf = (block: number) => (block === 96 ? '24:00' : hh(block + 1));

/** "05 to 11" → "05:00–11:00" (from its blocks, so "5 hrs to 11 hrs" reads the same). */
export function windowLabel(hours: string): string {
  const b = slotBlocks(hours);
  return b.length ? `${hh(b[0]!)}–${endOf(b[b.length - 1]!)}` : hours;
}

/** The DISCOM's ToD slab for a window by its name (PVVNL: Peak +15%, Off-peak −15%), when the bill doesn't give it. */
export const UP_TOD_SLAB_PCT = 15;
export const slabOfName = (name: string | null | undefined) =>
  name === 'Peak' ? UP_TOD_SLAB_PCT : name === 'Off-peak' ? -UP_TOD_SLAB_PCT : 0;

function bucketOf(tod: number, label: string, name: string | null, blocks: number[], periods: string[],
  iexKwh: number, solarKwh: number, demandKwh: number, carriedKwh = 0, bankKwh = 0,
  capKwh: number | null = null, slabPct = slabOfName(name)): OaBucket {
  // 1. the cap: OA over the window's OA-month consumption lapses (IEX and solar in proportion)
  const oa = iexKwh + solarKwh;
  const keep = capKwh != null && oa > Math.max(0, capKwh) ? Math.max(0, capKwh) / oa : 1;
  // 2. this month's consumption in the window: IEX, banked, then solar
  const s = settle3(iexKwh * keep, bankKwh, solarKwh * keep, demandKwh);
  const deliveredKwh = iexKwh + bankKwh + solarKwh;
  return {
    tod, label, name, blocks, hours: blocks.length / 4, periods,
    iexKwh, solarKwh, deliveredKwh, demandKwh, carriedKwh, bankKwh,
    iexUsedKwh: s.iexUsedKwh, bankUsedKwh: s.bankUsedKwh, solarUsedKwh: s.solarUsedKwh, usedKwh: 0,
    iexLeftKwh: s.iexLeftKwh, bankLeftKwh: s.bankLeftKwh, solarLeftKwh: s.solarLeftKwh, leftKwh: 0, bankOutKwh: 0,
    gridKwh: s.gridKwh, usedShare: null,
    slabPct, capKwh, overCapKwh: oa * (1 - keep), movedOutKwh: 0, movedOutIexKwh: 0, movedInKwh: 0, movedInIexKwh: 0, movedInSolarKwh: 0,
  };
}

/** A bucket's figures that follow from the rest: used, left, banked out and the used share. */
function finish(b: OaBucket): OaBucket {
  b.usedKwh = b.iexUsedKwh + b.bankUsedKwh + b.solarUsedKwh + b.movedInKwh;
  b.leftKwh = b.iexLeftKwh + b.bankLeftKwh + b.solarLeftKwh;
  b.bankOutKwh = b.solarLeftKwh * (1 - BANKING_LOSS);
  const ownUsed = b.iexUsedKwh + b.bankUsedKwh + b.solarUsedKwh + b.movedOutKwh;
  b.usedShare = b.deliveredKwh > 0 ? ownUsed / b.deliveredKwh : null;
  return b;
}

/**
 * 3. The IEX each window has left goes to the month's other windows that still draw on the grid, value for value: x
 * units out of a window at slab s become x × (1 + s) ÷ (1 + s′) units in a window at slab s′. Same-rate windows take
 * first, then cheaper (off-peak), then dearer (peak), each in the day's order. Solar stays in its window (and is banked)
 * unless `moveSolar`: a read bill that prints the credit (billBuckets), when banked solar left goes first, then IEX,
 * then solar. Never cyclic: a window with anything left has no grid. The buckets are changed in place.
 */
export function moveSurplus(buckets: OaBucket[], room?: Map<number, number>, moveSolar = false): void {
  const wins = buckets.filter((b) => b.tod !== 0);
  // a read bill prints where it credited the surplus: each window takes no more than the bill shows it taking
  const left = room ? new Map(room) : null;
  const space = (v: OaBucket) => Math.min(v.gridKwh, left ? left.get(v.tod) ?? 0 : Infinity);
  const rank = (g: OaBucket, v: OaBucket) => (v.slabPct === g.slabPct ? 0 : v.slabPct < g.slabPct ? 1 : 2);
  for (const g of wins) {
    const takers = wins.filter((v) => v !== g).sort((a, b) => rank(g, a) - rank(g, b) || b.slabPct - a.slabPct || a.tod - b.tod);
    for (const src of moveSolar ? (['bankLeftKwh', 'iexLeftKwh', 'solarLeftKwh'] as const) : (['iexLeftKwh'] as const)) {
      for (const v of takers) {
        if (g[src] <= 1e-9) break;
        const fg = 1 + g.slabPct / 100, fv = 1 + v.slabPct / 100;
        const give = Math.min(g[src], (space(v) * fv) / fg);
        if (give <= 1e-9) continue;
        const got = (give * fg) / fv;
        g[src] -= give; g.movedOutKwh += give;
        v.movedInKwh += got; v.gridKwh = Math.max(0, v.gridKwh - got);
        if (src === 'iexLeftKwh') { v.movedInIexKwh += got; g.movedOutIexKwh += give; } else v.movedInSolarKwh += got;
        if (left) left.set(v.tod, Math.max(0, (left.get(v.tod) ?? 0) - got));
      }
    }
  }
}

/** A window's OA-month consumption per window, from that month's consumption per block (the cap; kWh). */
export function capFromBlocks(demandByBlock: number[], windows: { tod: number; hours: string | null }[]): Map<number, number> {
  return new Map(windows.map((w) => [w.tod, slotBlocks(w.hours).reduce((a, b) => a + num(demandByBlock[b - 1]), 0)]));
}

/**
 * The buckets, in the windows' order, and their sums. `demandByBlock[i]` is block i + 1's metered kWh summed over
 * the consumption month; `nameOfBlock` gives a block's ToD name for the label.
 */
export function oaBuckets({ windows, rows, demandByBlock, nameOfBlock, stu = STU_LOSS, wheeling = WHEELING_LOSS, bankIn, cap }: {
  windows: BucketWindowIn[]; rows: BucketRowIn[]; demandByBlock: number[];
  nameOfBlock?: (block: number) => string | null; stu?: number; wheeling?: number;
  /** solar banked in from the month before, per window (tod → kWh, after the banking loss): see oa-banking.ts */
  bankIn?: Map<number, number>;
  /** each window's consumption in the OA month (tod → kWh): its OA over that lapses. None known: no cap */
  cap?: Map<number, number> | null;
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
    return bucketOf(w.tod, windowLabel(w.hours), w.name ?? nameOfBlock?.(blocks[0]!) ?? null, blocks, f.periods, f.iex, f.solar, demandOver(blocks),
      0, bankIn?.get(w.tod) ?? 0, cap?.get(w.tod) ?? null);
  });
  // periods in no window: kept, so no energy goes missing; consumption outside every window is theirs to draw on
  const other = fill.get(0);
  if (other) {
    const covered = new Set(buckets.flatMap((b) => b.blocks));
    const blocks = Array.from({ length: 96 }, (_, i) => i + 1).filter((b) => !covered.has(b));
    buckets.push(bucketOf(0, 'Other', null, blocks, other.periods, other.iex, other.solar, demandOver(blocks)));
  }
  moveSurplus(buckets);
  buckets.forEach(finish);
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

/** The figures of a bucket that add up across windows (and across plants, for the group). */
export const BUCKET_SUM_KEYS = ['iexKwh', 'solarKwh', 'deliveredKwh', 'demandKwh', 'carriedKwh', 'bankKwh', 'iexUsedKwh', 'bankUsedKwh',
  'solarUsedKwh', 'usedKwh', 'iexLeftKwh', 'bankLeftKwh', 'solarLeftKwh', 'leftKwh', 'bankOutKwh', 'gridKwh',
  'overCapKwh', 'movedOutKwh', 'movedOutIexKwh', 'movedInKwh', 'movedInIexKwh', 'movedInSolarKwh'] as const;

function totalOf(buckets: OaBucket[]): OaBucketTotal {
  const total: OaBucketTotal = {
    iexKwh: 0, solarKwh: 0, deliveredKwh: 0, demandKwh: 0, carriedKwh: 0, bankKwh: 0, iexUsedKwh: 0, bankUsedKwh: 0, solarUsedKwh: 0, usedKwh: 0,
    iexLeftKwh: 0, bankLeftKwh: 0, solarLeftKwh: 0, leftKwh: 0, bankOutKwh: 0, gridKwh: 0, usedShare: null,
    overCapKwh: 0, movedOutKwh: 0, movedOutIexKwh: 0, movedInKwh: 0, movedInIexKwh: 0, movedInSolarKwh: 0,
  };
  for (const b of buckets) for (const key of BUCKET_SUM_KEYS) total[key] += b[key];
  // the month's OA that went to consumption, in its own windows or credited to others (the units it went out as)
  const ownUsed = total.iexUsedKwh + total.bankUsedKwh + total.solarUsedKwh + total.movedOutKwh;
  total.usedShare = total.deliveredKwh > 0 ? ownUsed / total.deliveredKwh : null;
  return total;
}

/**
 * The buckets from a read DISCOM bill, in kVAh as the bill settles them: each of the bill's ToD windows filled with
 * A (IEX) and B (solar) of the UPSLDC periods it takes × (1 − STU) × (1 − the bill's line loss) ÷ its PF, capped at
 * the window's OA-month consumption the bill prints (prev_kvah: what's over is the bill's "extra purchased", which
 * lapses), set against the window's consumption, then the surplus credited across windows at the bill's slabs. The
 * grid left is the bill's billable units.
 */
export function billBuckets({ tod, rows, lineLossPct, pf, stu = STU_LOSS, nameOfBlock, bankIn, moveSolar }: {
  /** credit solar left to other windows; default: only as far as the bill's printed adjusted units show (room) */
  moveSolar?: boolean;
  tod: (BillTodIn & { prev_kvah?: number | null })[]; rows: BucketRowIn[]; lineLossPct: number | null; pf: number | null; stu?: number;
  nameOfBlock?: (block: number) => string | null;
  /** solar banked in from the month before, per window (tod → kVAh, after the banking loss) */
  bankIn?: Map<number, number>;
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
    // the cap: the OA-month consumption the bill prints; without it, what the bill calls extra purchased
    const cap = typeof t.prev_kvah === 'number' ? t.prev_kvah
      : num(t.extra_prev_kvah) > 0 ? Math.max(0, f.iex + f.solar - num(t.extra_prev_kvah)) : null;
    const name = slabName(t.slab_pct) ?? nameOfBlock?.(blocks[0]!) ?? null;
    return bucketOf(w.tod, windowLabel(w.hours), name, blocks, f.periods,
      f.iex, f.solar, num(t.consumption_kvah), 0, bankIn?.get(w.tod) ?? 0, cap, t.slab_pct ?? slabOfName(name));
  });
  const other = fill.get(0);
  if (other) buckets.push(bucketOf(0, 'Other', null, [], other.periods, other.iex, other.solar, 0));
  // where the bill credited the surplus: a window adjusted beyond what its own OA met took it (as printed). Without
  // every window's adjusted units, the same-rate-first order
  const printed = buckets.filter((b) => b.tod !== 0).map((b) => [b, tod.find((x) => x.tod === b.tod)?.adjusted_kvah] as const);
  const room = printed.every(([, a]) => typeof a === 'number')
    ? new Map(printed.map(([b, a]) => [b.tod, Math.max(0, a! - (b.iexUsedKwh + b.bankUsedKwh + b.solarUsedKwh))]))
    : undefined;
  moveSurplus(buckets, room, moveSolar ?? !!room);
  buckets.forEach(finish);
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
  // slots 1–4 of a UP summer bill are the summer windows whatever hours were printed (winter, blank or otherwise)
  if (!sorted.every((r, i) => r.tod === i + 1)) return [...rows];
  return sorted.map((r, i) => ({ ...r, hours: UP_TOD_WINDOWS.summer[i]! }));
}

/** A tariff ToD type ("off_peak_1", "PEAK", "normal_2") as a window name: Normal, Peak or Off-peak. */
const tariffKind = (type: string) => {
  const t = type.toLowerCase().replace(/[^a-z]/g, '');
  return t.startsWith('offpeak') ? 'Off-peak' : t.startsWith('peak') ? 'Peak' : t.startsWith('normal') ? 'Normal' : null;
};
const hourOf = (block: number) => String(Math.floor(((block - 1) % 96) / 4)).padStart(2, '0');

/**
 * The DISCOM's ToD windows from the tariff on file (state_grid_discom_tariff: a ToD type per 15-minute block, 1 =
 * 00:00–00:15). Walking the day from 05:00, a window ends where the type changes; the two runs either side of
 * midnight join when they are the same kind (off_peak_2 23–24 and off_peak_1 00–05 make 23–05). Hours are written as
 * the bill writes them ("05 to 11"), windows numbered in the day's order. Null unless all 96 blocks are typed and every
 * window starts and ends on the hour.
 */
export function windowsFromTariff(blocks: { block: number; tod_type: string }[]): BucketWindowIn[] | null {
  const type = new Map(blocks.map((b) => [b.block, b.tod_type]));
  if (type.size !== 96 || [...type.keys()].some((b) => b < 1 || b > 96)) return null;
  const order = Array.from({ length: 96 }, (_, i) => ((i + 20) % 96) + 1);   // 21..96, 1..20
  const runs: { type: string; from: number; to: number }[] = [];
  for (const b of order) {
    const t = type.get(b)!;
    const last = runs.at(-1);
    const joins = last && (last.type === t || (b === 1 && tariffKind(last.type) != null && tariffKind(last.type) === tariffKind(t)));
    if (joins) { last.to = b; last.type = t; } else runs.push({ type: t, from: b, to: b });
  }
  if (runs.some((r) => (r.from - 1) % 4 !== 0 || r.to % 4 !== 0)) return null;
  return runs.map((r, i) => ({ tod: i + 1, hours: `${hourOf(r.from)} to ${hourOf(r.to + 1)}`, name: tariffKind(r.type) }));
}

/**
 * A read bill's ToD rows on the DISCOM tariff's hours for the month (windowsFromTariff): some bills print the other
 * season's hours (B2's February 2026 bill printed the summer hours while its slabs, 0 / 0 / +15% / −15%, are the
 * winter ones). The bill's figures stay with their TOD rows; the hours come from the tariff, row by row in the day's
 * order from 05:00 (TOD-1 is the bill's first window). Rows unchanged when the counts differ or there is no tariff.
 */
export function billHoursFromTariff<T extends { tod: number; hours: string | null }>(
  rows: readonly T[], tariff: readonly BucketWindowIn[] | null | undefined,
): T[] {
  if (!tariff || tariff.length !== rows.length || rows.length < 2) return [...rows];
  return [...rows].sort((a, b) => a.tod - b.tod).map((r, i) => ({ ...r, hours: tariff[i]!.hours }));
}

/**
 * Which read bill's windows a consumption month takes (`usable`: the plant's bills with windows, newest first): the
 * month's own bill; else the plant's latest bill in the same season. For a UP plant a borrowed bill must carry the
 * season's windows (upWindowsFor), since some bills print the other season's hours; one that doesn't is passed over.
 * Null when none fits.
 */
export function pickBillWindows<R extends { hours: string | null }>(
  month: string, usable: readonly (readonly [string, R[]])[], isUp: boolean,
): readonly [string, R[]] | null {
  const own = usable.find(([m]) => m === month);
  if (own) return own;
  const season = upWindowsFor(month).map((w) => slotBlocks(w.hours).join(',')).sort().join('|');
  return usable.find(([m, rows]) => m < month && isWinterBill(m) === isWinterBill(month)
    && (!isUp || rows.map((r) => slotBlocks(r.hours ?? '').join(',')).sort().join('|') === season)) ?? null;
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


/** What the DISCOM set off for the month, window by window, priced at the bill-issue month's ToD rates. */
export interface DiscomSetOff {
  /** 'bill': the read OA adjustment bill (kVAh as billed); 'meter': the plant meter with the DISCOM's rules applied */
  source: 'bill' | 'meter';
  billNo: string | null;
  windows: { label: string; rate: number; units: number; gridRs: number; overCap: number; left: number; movedIn: number; movedOut: number }[];
  /** grid units the open access replaced (kVAh, or kWh ÷ PF for the meter), and their energy charge, ₹ */
  units: number; gridRs: number;
  /** OA over the OA month's use (lapsed), left unused after the moves, and credited between windows, same units */
  overCap: number; left: number; moved: number;
}

/** The DISCOM's set-off from the month's OA buckets (lib/oa-buckets.ts: cap, IEX then banked then solar, leftovers
 *  credited between windows at the ToD rate ratio), each window priced at the ToD rate of the block it starts in.
 *  `perUnit` turns bucket units into billed units: 1 for a bill (kVAh), 1 ÷ PF for the meter (kWh). Null when a
 *  window has no rate. */
export function discomSetOff(buckets: OaBucket[], tariff: { block: number; baseRate: number | null }[], source: DiscomSetOff['source'], billNo: string | null, perUnit = 1): DiscomSetOff | null {
  const rateOf = new Map(tariff.filter((t) => t.baseRate != null).map((t) => [t.block, t.baseRate!]));
  const windows: DiscomSetOff['windows'] = [];
  for (const b of buckets) {
    if (b.tod === 0 && b.usedKwh <= 0) continue;
    const rate = rateOf.get(b.blocks[0] ?? -1);
    if (rate == null) return null;
    const units = b.usedKwh * perUnit;
    windows.push({ label: b.label, rate, units, gridRs: units * rate, overCap: b.overCapKwh * perUnit, left: b.leftKwh * perUnit,
      movedIn: b.movedInKwh * perUnit, movedOut: b.movedOutKwh * perUnit });
  }
  if (!windows.length) return null;
  const add = (k: 'units' | 'gridRs' | 'overCap' | 'left' | 'movedOut') => windows.reduce((a, w) => a + w[k], 0);
  return { source, billNo, windows, units: add('units'), gridRs: add('gridRs'), overCap: add('overCap'), left: add('left'), moved: add('movedOut') };
}
