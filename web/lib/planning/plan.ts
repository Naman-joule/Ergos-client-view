// One plant's month: its load day by day, what the next bill can set the purchases against, the bids, and the checks. Pure.
import { prevMonthLevel } from './baseline.ts';
import { AVG_MONTH_DAYS, blockTime, monthDays, monthName, nextMonth, weekday } from './calendar.ts';
import { optimise, type OptBlock } from './optimise.ts';
import type { PriceBook } from './price.ts';
import { contribution, loadFromSkus, type ProductionModel } from './production-model.ts';
import { groupBy, sum } from './stats.ts';
import {
  BLOCK_KWH_PER_MW, DEFAULT_SETTINGS, PRICE_CAP_RS_MWH, SEASON_FACTORS,
  type KeptDay, type LimitEntry, type Limits, type PlanBlock, type PlanBucket, type PlanCheck, type PlanDay, type PlanFlag, type PlanInputs, type PlanResult,
  type Plant, type Revision, type SeasonChoice, type Settlement, type TodWindow,
} from './types.ts';

export interface TodBlock { bucket: string; rate: number }
interface LoadDay { date: string; kind: 'work' | 'off'; kwh: number; source: string }

/** The season choice for a month in a plant's row of the seasonality grid ('01'…'12' → choice). */
export type SeasonRow = Record<string, SeasonChoice>;
export const seasonOf = (row: SeasonRow | undefined, month: string): SeasonChoice => row?.[month.slice(5, 7)] ?? 'normal';

/** The first day a revision plans, or null when that is the whole month (no revision, or one from the 1st). */
export const revisionStart = (rev: Revision | null | undefined): string | null => (rev && Object.keys(rev.days ?? {}).length ? rev.from : null);

/** The limits a bid must stay within. A NOC of 0 means nothing may be bought; no contract demand entered means the connected load. */
export function limitsFor(entry: LimitEntry | undefined, p: Pick<Plant, 'connectedMw' | 'bill'>): Limits {
  const noc = entry?.noc_mw ?? null, kva = entry?.contract_kva || (p.connectedMw ? p.connectedMw * 1000 : null);
  const cd = kva ? (kva * p.bill.pf) / 1000 : null, caps = [noc, cd].filter((x): x is number => x != null);
  return { noc_mw: noc, contract_kva: kva, cd_mw: cd, contract_confirmed: !!entry?.contract_kva, block_cap_mw: caps.length ? Math.min(...caps) : 0, noc_valid_to: entry?.noc_valid_to ?? null };
}

/** The ToD bucket and grid rate of each block, on the hours of one bill and the plant's latest rates. */
export function todBlocks(p: Plant, windows: readonly TodWindow[]): TodBlock[] {
  const rate = new Map<string, number>();
  let base: number | null = null;
  for (const tod of new Set(windows.map((w) => w.tod))) {
    const last = p.billTod.filter((t) => t.tod === tod).sort((a, b) => (a.month < b.month ? -1 : 1)).at(-1);
    if (last) { rate.set(tod, last.rate); if (last.slabPct === 0) base = last.rate; }
  }
  const by = new Map(windows.map((w) => [w.block, w]));
  return Array.from({ length: 96 }, (_, i) => {
    const w = by.get(i + 1), r = w && (rate.get(w.tod) ?? base);      // a window the plant's bills never carried: the base rate
    if (!w || by.size !== 96 || windows.length !== 96) throw new Error(`${p.label}: the ToD hours do not cover the day once`);
    if (r == null) throw new Error(`${p.label}: no grid rate for ${w.hours}; the plant has no bill with it yet`);
    return { bucket: `${w.name || 'Normal'} ${w.hours}`, rate: r };
  });
}

interface MonthLoad { days: LoadDay[]; sku: ReturnType<typeof loadFromSkus> | null }
/** Each day's kind and load. In a revision the days before it keep the load they were bid on, and SKU quantities cover the days from there. */
export function monthLoad(p: Plant, month: string, inputs: PlanInputs, choice: SeasonChoice, model: ProductionModel | null, rev: Revision | null): MonthLoad {
  const days = monthDays(month), off = new Set(inputs.off_days ?? []), kept: Record<string, KeptDay> = rev?.days ?? {};
  const sku = inputs.mode === 'production' && model ? loadFromSkus(model, month, inputs.qty ?? {}, new Set([...off, ...Object.keys(kept)])) : null;
  const prev = prevMonthLevel(p, month).kwhDay, normal = (p.normalKwh / AVG_MONTH_DAYS) * SEASON_FACTORS[choice];
  return { sku, days: days.map((date) => {
    const k = kept[date];
    if (k) return { date, kind: k.kind, kwh: k.load_kwh, source: k.source };
    if (off.has(date)) return { date, kind: 'off', kwh: p.offKwh, source: 'off day' };
    const w = p.weekday[weekday(date)]!;
    let kwh = normal * w, source = 'season';
    if (sku) { kwh = sku.perDay[date]!; source = 'production'; }
    else if (inputs.mode === 'pct_prev' && prev) { kwh = prev * (1 + (inputs.pct_prev ?? 0) / 100) * w; source = 'pct_prev'; }
    for (const s of inputs.mw_segments ?? []) {       // an operating level overrides everything else for its dates
      if ((s.from ?? days[0]!) <= date && date <= (s.to ?? days.at(-1)!)) { kwh = s.mw * 24_000; source = `${s.mw} MW`; }
    }
    return { date, kind: 'work', kwh, source };
  }) };
}

/** What the bill that settles `month`'s purchases has to set them against: the next month's consumption per ToD bucket. */
export function settlementOf(p: Plant, month: string, next: { inputs: PlanInputs | null; rev: Revision | null; source: string | null }, choice: SeasonChoice,
  model: ProductionModel | null, windows: readonly TodWindow[]): Settlement {
  const m = nextMonth(month), inputs = next.inputs ?? { mode: 'season' as const, off_days: [], mw_segments: [], pct_prev: null, qty: {}, settings: {} };
  const { days } = monthLoad(p, m, inputs, inputs.season_choice ?? choice, model, next.rev);
  const load: Record<string, number> = {};
  todBlocks(p, windows).forEach((t, i) => { load[t.bucket] = (load[t.bucket] ?? 0) + sum(days.map((d) => (d.kind === 'off' ? p.shapeOff : p.shapeWork)[i]! * d.kwh)); });
  return { month: m, load_kwh: load, source: next.source ?? `${choice} month in the seasonality grid` };
}

const n1 = (x: number) => x.toLocaleString('en-IN', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const n0 = (x: number) => Math.round(x).toLocaleString('en-IN');

export interface PlanContext {
  plant: Plant; month: string; inputs: PlanInputs; limits: LimitEntry | undefined; seasonChoice: SeasonChoice;
  model: ProductionModel | null; settlement: Settlement; settleWindows: readonly TodWindow[]; prices: PriceBook; revision: Revision | null;
}

export function planMonth(c: PlanContext): PlanResult {
  const { plant: p, month, inputs, prices, settlement } = c, rev = c.revision, start = revisionStart(rev);
  const set = { ...DEFAULT_SETTINGS, fppa_pct: p.bill.fppaPct, ...Object.fromEntries(Object.entries(inputs.settings ?? {}).filter(([, v]) => v != null)) } as PlanResult['settings'];
  const choice = inputs.season_choice ?? c.seasonChoice, notes = [...p.notes];
  const { days: load, sku } = monthLoad(p, month, inputs, choice, c.model, rev);
  if (start) notes.push({ key: 'revision', value: `from ${start}`, source: `revision ${rev!.no}`, effect: 'earlier days keep their bids, counted against each ToD bucket as if all cleared; only later days are planned again' });
  if (sku) notes.push({ key: 'production_model', value: `${n0(sku.tonnes)} t planned${start ? ` from ${start}` : ''}`, source: `${p.label} load model`, effect: 'daily load from tonnes' });
  if (inputs.mode === 'pct_prev') {
    const prev = prevMonthLevel(p, month);
    notes.push({ key: 'previous_month', value: prev.kwhDay ? `${n0(prev.kwhDay)} kWh a day` : 'none', source: prev.source, effect: `level = previous month ${(inputs.pct_prev ?? 0) >= 0 ? '+' : ''}${inputs.pct_prev ?? 0}%` });
  }
  const limits = limitsFor(c.limits, p), L = p.landed;
  const mult = ((1 + set.fppa_pct / 100) * (1 + (p.bill.edPct - p.bill.rebatePct) / 100)) / p.bill.pf;
  const tod = todBlocks(p, c.settleWindows);       // the hours on the bill that settles this month's purchases
  if (start) {
    const want = load.filter((d) => d.date < start).map((d) => d.date), have = Object.keys(rev!.days).sort();
    if (want.join() !== have.join() || have.some((d) => rev!.days[d]!.mw.length !== 96 || rev!.days[d]!.price.length !== 96)) throw new Error('the revision does not hold the bids of every earlier day');
  }
  const opt: (OptBlock & { day: LoadDay })[] = load.flatMap((day) => tod.map((t, i) => {
    const price = prices.get(day.date, i + 1), k = start && day.date < start ? rev!.days[day.date]! : null;
    return { day, date: day.date, block: i + 1, bucket: t.bucket, loadKwh: day.kwh * (day.kind === 'off' ? p.shapeOff : p.shapeWork)[i]!, solarKwh: p.solarP50[i]!, avoided: t.rate * mult,
      p10: price?.p10 ?? null, p50: price?.p50 ?? null, p90: price?.p90 ?? null, canBid: day.kind === 'work' && day.date <= (limits.noc_valid_to ?? '9999'), kept: k ? { mw: k.mw[i]!, price: k.price[i]! } : null };
  }));
  const { rows, buckets } = optimise(opt, { blockCapMw: limits.block_cap_mw, lossFactor: L.lossFactor, perKwh: L.perKwh, perDay: L.perDay,
    quantityBuffer: set.quantity_buffer, priceMargin: set.price_margin, minDaySavings: set.min_day_savings }, settlement.load_kwh);
  notes.push({ key: 'settlement', value: `${n0(sum(Object.values(settlement.load_kwh)) / 1000)} MWh used in ${monthName(settlement.month)}`, source: settlement.source,
    effect: `purchases of this month are set off in the ${monthName(settlement.month)} bill, per ToD bucket; the cap takes the lower of the two months` });
  const blocks: PlanBlock[] = opt.map((b, i) => {
    const r = rows[i]!, clearedKwh = r.mw * BLOCK_KWH_PER_MW;
    return { date: b.date, block: b.block, time: blockTime(b.block), bucket: b.bucket, kind: b.day.kind, kept: !!b.kept, source: b.day.source, loadKwh: b.loadKwh, solarKwh: b.solarKwh, avoided: b.avoided,
      p10: b.p10, p50: b.p50, p90: b.p90, mw: r.mw, maxPrice: r.maxPrice, clearedKwh, deliveredKwh: clearedKwh * L.lossFactor, landed: r.landed,
      savingsP50: r.savingsP50, savingsP10: r.savingsP10, savingsP90: r.savingsP90, gated: r.gated, mayNotClear: r.mw > 0 && b.p90 != null && b.p90 * 1000 > r.maxPrice };
  });
  const mwh = (g: PlanBlock[], k: 'loadKwh' | 'solarKwh' | 'clearedKwh' | 'deliveredKwh') => sum(g.map((b) => b[k])) / 1000;
  const days: PlanDay[] = [...groupBy(blocks, (b) => b.date)].map(([date, g]) => {
    const loadMwh = mwh(g, 'loadKwh'), solarMwh = mwh(g, 'solarKwh'), deliveredMwh = mwh(g, 'deliveredKwh');
    return { date, kind: g[0]!.kind, source: g[0]!.source, loadMwh, solarMwh, bidMwh: mwh(g, 'clearedKwh'), deliveredMwh, gridMwh: Math.max(loadMwh - deliveredMwh - solarMwh, 0),
      bidBlocks: g.filter((b) => b.mw > 0).length, peakMw: Math.max(...g.map((b) => b.mw)), savingsP50: sum(g.map((b) => b.savingsP50)), savingsP10: sum(g.map((b) => b.savingsP10)),
      savingsP90: sum(g.map((b) => b.savingsP90)), gated: g[0]!.gated, kept: g[0]!.kept };
  });
  const bids = blocks.filter((b) => b.mw > 0), settleKwh = sum(buckets.map((b) => b.settleKwh)), delivered = sum(blocks.map((b) => b.deliveredKwh));
  const totals = {
    keptBidMwh: mwh(blocks.filter((b) => b.kept), 'clearedKwh'), loadMwh: mwh(blocks, 'loadKwh'), solarMwh: mwh(blocks, 'solarKwh'), bidMwh: mwh(blocks, 'clearedKwh'), deliveredMwh: delivered / 1000,
    gridMwh: sum(buckets.map((b) => b.gridKwh)) / 1000, settleMonth: settlement.month, settleLoadMwh: settleKwh / 1000,
    savingsP50: sum(blocks.map((b) => b.savingsP50)), savingsP10: sum(blocks.map((b) => b.savingsP10)), savingsP90: sum(blocks.map((b) => b.savingsP90)),
    workDays: load.filter((d) => d.kind === 'work').length, bidDays: days.filter((d) => d.bidMwh > 0).length, replacedPct: settleKwh ? delivered / settleKwh : 0,
    avgMaxPrice: bids.length ? sum(bids.map((b) => b.maxPrice)) / bids.length : 0,
  };
  const flags: PlanFlag[] = [];
  if (limits.noc_mw == null) flags.push({ flag: 'NO_NOC', detail: 'No NOC entered for this plant: no bid sheet until it is.' });
  if (limits.noc_valid_to && limits.noc_valid_to < load.at(-1)!.date) flags.push({ flag: 'NOC_ENDS', detail: `The NOC is valid to ${limits.noc_valid_to}: nothing is bid after that.` });
  if (!limits.contract_confirmed) flags.push({ flag: 'CONTRACT_DEMAND_UNCONFIRMED', detail: `Contract demand taken as the connected load in Ergos (${n0(limits.contract_kva ?? 0)} kVA): confirm it.` });
  for (const k of buckets) {
    if (k.keptKwh <= k.capKwh + 1e-6 || k.keptKwh === 0) continue;
    const over = k.keptKwh + k.solarKwh - Math.min(k.loadKwh, k.settleKwh);
    flags.push({ flag: 'EARLIER_BIDS_OVER_CAP', detail: `${k.bucket}: the bids already placed are ${n1((k.keptKwh - k.capKwh) / 1000)} MWh over the new cap, so no more is bid there${over > 0 ? `; up to ${n1(over / 1000)} MWh may be left unsettled` : ''}.` });
  }
  if (!blocks.some((b) => b.p50 != null)) flags.push({ flag: 'NO_PRICE_FORECAST', detail: `There is no price forecast for ${monthName(month)} yet, so there are no bids.` });
  if (choice !== 'normal' && load.some((d) => d.source === 'season')) flags.push({ flag: 'SEASON', detail: `${choice === 'lean' ? 'Lean' : 'High'} month: Normal × ${SEASON_FACTORS[choice].toFixed(2)}.` });
  const checks = runChecks(blocks, buckets, limits, L, set, days, start ? rev : null);
  if (checks.some((k) => !k.ok)) flags.push({ flag: 'CHECK_FAILED', detail: checks.filter((k) => !k.ok).map((k) => k.check).join(', ') });
  return {
    plant: p.label, plantName: p.name, month, season: choice, settings: set, limits, blocks, buckets, days, totals, checks, flags, notes, priceSource: prices.source, landed: L, settlement,
    revision: start ? { from: start, no: rev!.no } : null,
    production: sku ? { tonnes: sku.tonnes, familyT: sku.familyT, contribution: contribution(c.model!, sku.familyT, monthDays(month).filter((d) => !rev || d >= rev.from).length) } : null,
  };
}

const close = (a: number, b: number) => Math.abs(a - b) <= 1e-8 + 1e-5 * Math.abs(b);

/** Worked out again from the finished blocks, apart from how the bids were made. A failure stops the bid sheets. */
export function runChecks(blocks: readonly PlanBlock[], buckets: readonly PlanBucket[], lim: Limits, L: Plant['landed'], set: PlanResult['settings'], days: readonly PlanDay[], rev: Revision | null): PlanCheck[] {
  const out: PlanCheck[] = [], bids = blocks.filter((b) => b.mw > 0 && !b.kept);      // a revision's earlier days are already placed
  const every = (check: string, ok: (b: PlanBlock) => boolean, detail: string) => { const failures = bids.filter((b) => !ok(b)).length; out.push({ check, ok: !failures, failures, detail }); };
  const one = (check: string, ok: boolean, detail: string) => out.push({ check, ok, failures: ok ? 0 : 1, detail });
  if (lim.noc_mw != null) every('bid within the NOC', (b) => b.mw <= lim.noc_mw! + 1e-9, `${lim.noc_mw} MW`);
  if (lim.noc_valid_to) every('no bids after the NOC ends', (b) => b.date <= lim.noc_valid_to!, `valid to ${lim.noc_valid_to}`);
  if (lim.cd_mw) every('bid within contract demand', (b) => b.mw <= lim.cd_mw! + 1e-9, `${n0(lim.contract_kva!)} kVA × PF`);
  every('a limit is set before any bid', () => lim.block_cap_mw > 0, 'NOC or contract demand');
  one('each ToD bucket within its cap', buckets.every((k) => k.plannedKwh <= Math.max(k.capKwh, k.keptKwh) + 1e-6), `IEX at the meter ≤ ${Math.round((1 - set.quantity_buffer) * 100)}% of the lower month's consumption − OA solar`);
  one('no surplus left unsettled', buckets.every((k) => k.plannedKwh <= k.keptKwh + 1e-6 || k.plannedKwh + k.solarKwh <= Math.min(k.loadKwh, k.settleKwh) + 1e-6), 'IEX + OA solar within the bucket in the purchase month and in the bill month');
  every('max price keeps landed under the grid margin', (b) => b.maxPrice / 1000 <= (1 - set.price_margin) * b.avoided * L.lossFactor - L.perKwh + 1e-6, `landed ≤ ${Math.round((1 - set.price_margin) * 100)}% of the grid tariff`);
  every('bids only where the forecast clears', (b) => b.p50 != null && b.p50 * 1000 <= b.maxPrice + 1e-6, 'expected price ≤ max price');
  every('no bids on days off', (b) => b.kind !== 'off', 'days marked off');
  every('quantity on the 0.1 MW step', (b) => Math.abs(b.mw * 10 - Math.round(b.mw * 10)) < 1e-6, 'rounded down');
  every('price within 0 and the cap, whole rupees', (b) => b.maxPrice >= 0 && b.maxPrice <= PRICE_CAP_RS_MWH && b.maxPrice % 1 === 0, '₹/MWh');
  one('day totals equal the blocks', close(sum(days.map((d) => d.bidMwh)), sum(blocks.map((b) => b.clearedKwh)) / 1000), 'MWh');
  one('savings totals equal the blocks', close(sum(days.map((d) => d.savingsP50)), sum(blocks.map((b) => b.savingsP50))), '₹');
  if (rev) one('earlier days unchanged', blocks.filter((b) => b.kept).every((b) => close(b.mw, rev.days[b.date]!.mw[b.block - 1]!) && close(b.maxPrice, rev.days[b.date]!.price[b.block - 1]!)), `before ${rev.from}`);
  return out;
}

/** The days before `start` as they were bid, for a revision to keep. */
export function snapshot(blocks: readonly Pick<PlanBlock, 'date' | 'block' | 'kind' | 'source' | 'loadKwh' | 'mw' | 'maxPrice'>[], start: string): Record<string, KeptDay> {
  return Object.fromEntries([...groupBy(blocks.filter((b) => b.date < start), (b) => b.date)].map(([d, g]) => {
    const s = [...g].sort((a, b) => a.block - b.block);
    return [d, { kind: s[0]!.kind, source: s[0]!.source, load_kwh: sum(s.map((b) => b.loadKwh)), mw: s.map((b) => Math.round(b.mw * 1000) / 1000), price: s.map((b) => b.maxPrice) }];
  }));
}
