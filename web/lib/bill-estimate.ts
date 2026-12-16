// Estimated DISCOM bill and ToD slot inputs for consumption months without a read DISCOM bill yet
// (e.g. November and December 2026). Pure, so the node:test suite can load it.
//
// Produces a BillHeaderIn and BillTodIn[] from metered (or projected) demand, app_bill_tariff, UPSLDC's
// energy account for the OA month, and defaults carried from the plant's latest read bill in the same
// season (fixed charges, line loss, PF, ED, rebate, and FPPA when no override/tariff FPPA is published).
// Passing the result into billSavings() yields the exact same Realised savings and By ToD slot structure.

import {
  slotBlocks, slotForPeriod, type BillHeaderIn, type BillTodIn, type UpsldcRowIn,
} from './bill-savings.ts';
import type { BucketWindowIn } from './oa-buckets.ts';
import { daysInMonth } from './oa-timeline.ts';
import {
  DUTY, STU_LOSS, WHEELING_LOSS, fppaOverride, isWinterMonth, powerFactor,
  settleAgainst, slotOf, toWinterSlots,
} from './settled.ts';

/**
 * Date range [from, to] to read completed meter days for `consumptionMonth`, excluding `today` while
 * `consumptionMonth` is still running (so a partial current day never pulls down the daily average).
 */
export function estimateMeterRange(consumptionMonth: string, today: string): { from: string; to: string; partial: boolean; daysInMonth: number } {
  const days = daysInMonth(consumptionMonth);
  const from = `${consumptionMonth}-01`;
  const end = `${consumptionMonth}-${String(days).padStart(2, '0')}`;
  const partial = end > today;
  if (!partial) return { from, to: end, partial: false, daysInMonth: days };
  if (today <= from) return { from, to: today, partial: true, daysInMonth: days };
  const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  return { from, to: yesterday < from ? from : yesterday, partial: true, daysInMonth: days };
}

/** Days still to project so an incomplete meter month (current or past with gaps) scales to a full month. */
export function estimateAheadDays(consumptionMonth: string, meterDays: number): number {
  if (meterDays <= 0) return 0;
  return Math.max(0, daysInMonth(consumptionMonth) - meterDays);
}

export interface TariffSlotRateIn {
  block: number;
  tod: string | null;
  baseRate: number | null;
  fppcaPct?: number | null;
}

export interface EstimateAssumptions {
  lineLossPct: number;
  pf: number;
  fppaPct: number;
  edPct: number;
  rebatePct: number;
  fixedRs: number;
  fppaSource: 'override' | 'tariff' | 'prior-bill' | 'default';
  tariffSource: 'tariff' | 'prior-bill' | 'mixed' | 'missing';
}

const n = (v: number | null | undefined) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const normHours = (h: string | null) => (h ?? '').toLowerCase().replace(/\s+/g, ' ').trim();

export function buildEstimatedBillInputs({
  month,
  oaMonth,
  issueMonth,
  state,
  windows,
  demandByBlock,
  tariff,
  upsldc,
  priorHeader,
  priorTod,
  stu = STU_LOSS,
}: {
  month: string;
  oaMonth: string;
  issueMonth: string;
  state: string | null;
  windows: BucketWindowIn[];
  demandByBlock: number[];
  tariff: TariffSlotRateIn[];
  upsldc: UpsldcRowIn[];
  priorHeader: BillHeaderIn | null;
  priorTod: BillTodIn[];
  stu?: number;
}): { header: BillHeaderIn; tod: BillTodIn[]; assumptions: EstimateAssumptions } {
  const wins = [...windows].filter((w) => slotBlocks(w.hours).length > 0).sort((a, b) => a.tod - b.tod);

  const pf = priorHeader?.power_factor && priorHeader.power_factor > 0
    ? priorHeader.power_factor
    : powerFactor(state, oaMonth);
  const lineLossPct = priorHeader?.line_loss_pct != null ? priorHeader.line_loss_pct : WHEELING_LOSS * 100;
  const lineLoss = lineLossPct / 100;
  const edPct = priorHeader?.ed_rs === 0 ? 0 : (priorHeader?.ed_pct ?? DUTY * 100);
  const rebatePct = priorHeader?.rebate_pct ?? 0;
  const fixedRs = priorHeader?.fixed_rs ?? 0;

  // Normalize tariff blocks (apply winter re-layout for Sep–Mar issue months when blocks carry summer names)
  const rawTariff = tariff.map((t) => ({
    block: t.block,
    tod: t.tod,
    baseRate: t.baseRate,
    fppcaPct: n(t.fppcaPct),
  }));
  const laidTariff = isWinterMonth(issueMonth) ? toWinterSlots(rawTariff) : rawTariff;
  const tariffByBlock = new Map(laidTariff.map((t) => [t.block, t]));

  // FPPA: app override > non-zero tariff FPPCA > prior read bill's FPPA > 0
  const ov = fppaOverride(state, month);
  const nonZeroTariffFppa = rawTariff.find((t) => Math.abs(t.fppcaPct) > 1e-9)?.fppcaPct ?? null;
  const fppaSource: EstimateAssumptions['fppaSource'] = ov != null
    ? 'override'
    : nonZeroTariffFppa != null
      ? 'tariff'
      : priorHeader?.fppa_pct != null
        ? 'prior-bill'
        : 'default';
  const fppaPct = ov ?? nonZeroTariffFppa ?? priorHeader?.fppa_pct ?? 0;

  // Normal rate for slab_pct computation when derived from block tariffs
  const normalRates = laidTariff
    .filter((t) => slotOf(t.tod) === 'normal' && t.baseRate != null)
    .map((t) => t.baseRate!);
  const normalFromPrior = priorTod.find((t) => t.slab_pct === 0 && t.rate != null)?.rate ?? null;
  const normalRate = normalRates.length
    ? Math.round((normalRates.reduce((a, b) => a + b, 0) / normalRates.length) * 10000) / 10000
    : normalFromPrior;

  const toKvah = (mwh: number) => (mwh * 1000 * (1 - stu) * (1 - lineLoss)) / pf;
  let fromTariffCount = 0;
  let fromPriorCount = 0;
  let missingCount = 0;

  const tod: BillTodIn[] = wins.map((w) => {
    const blocks = slotBlocks(w.hours);
    const rows = upsldc.filter((r) => slotForPeriod(r.time_period, wins) === w.tod);
    const aMwh = rows.reduce((s, r) => s + n(r.inter_state_schedule_mwh), 0);
    const bMwh = rows.reduce((s, r) => s + n(r.intra_state_share_mwh), 0);
    const cMwh = rows.reduce(
      (s, r) => s + (r.total_share_mwh ?? n(r.inter_state_schedule_mwh) + n(r.intra_state_share_mwh)),
      0,
    );
    const oaPeripheryKwh = rows.some((r) => r.total_share_after_losses_mwh != null)
      ? rows.reduce((s, r) => s + (r.total_share_after_losses_mwh ?? 0), 0) * 1000
      : cMwh * 1000 * (1 - stu);

    const demandKwh = blocks.reduce((s, b) => s + n(demandByBlock[b - 1]), 0);
    const consumptionKvah = demandKwh / pf;
    const iexKvah = toKvah(aMwh);
    const solarKvah = toKvah(bMwh);
    const settled = settleAgainst(iexKvah, solarKvah, consumptionKvah);

    const blockRates = blocks
      .map((b) => tariffByBlock.get(b)?.baseRate)
      .filter((r): r is number => r != null && Number.isFinite(r));
    const tariffRate = blockRates.length
      ? Math.round((blockRates.reduce((a, b) => a + b, 0) / blockRates.length) * 10000) / 10000
      : null;

    const priorSlot = priorTod.find((p) => normHours(p.hours) === normHours(w.hours))
      ?? priorTod.find((p) => p.tod === w.tod)
      ?? null;

    const rate = tariffRate ?? priorSlot?.rate ?? null;
    if (tariffRate != null) fromTariffCount++;
    else if (priorSlot?.rate != null) fromPriorCount++;
    else missingCount++;

    let slabPct: number | null = priorSlot?.slab_pct ?? null;
    if (rate != null && normalRate != null && normalRate > 0) {
      if (!(priorSlot?.slab_pct != null && priorSlot.rate === rate)) {
        const computed = Math.round(((rate / normalRate) - 1) * 10000) / 100;
        slabPct = computed === 0 ? 0 : computed;
      }
    }

    return {
      tod: w.tod,
      hours: w.hours,
      consumption_kvah: consumptionKvah,
      oa_periphery_kwh: oaPeripheryKwh,
      available_kvah: iexKvah + solarKvah,
      extra_prev_kvah: 0,
      adjusted_kvah: settled.iexUsedKwh + settled.solarUsedKwh,
      billable_kvah: settled.gridKwh,
      slab_pct: slabPct,
      rate,
      amount_rs: rate != null ? settled.gridKwh * rate : null,
    };
  });

  const energyRs = tod.reduce((s, t) => s + n(t.amount_rs), 0);
  const header: BillHeaderIn = {
    line_loss_pct: lineLossPct,
    power_factor: pf,
    fppa_pct: fppaPct,
    ed_pct: edPct,
    rebate_pct: rebatePct,
    energy_rs: energyRs,
    fixed_rs: fixedRs,
    minimum_rs: 0,
    excess_demand_rs: 0,
    low_pf_rs: 0,
    ed_rs: edPct === 0 ? 0 : null,
    fppa_rs: null,
    rebate_rs: null,
    lpsc_rs: 0,
    arrear_rs: 0,
    net_payable_rs: null,
  };

  const tariffSource: EstimateAssumptions['tariffSource'] = missingCount === wins.length
    ? 'missing'
    : fromPriorCount === 0 && missingCount === 0
      ? 'tariff'
      : fromTariffCount === 0
        ? 'prior-bill'
        : 'mixed';

  return {
    header,
    tod,
    assumptions: {
      lineLossPct,
      pf,
      fppaPct,
      edPct,
      rebatePct,
      fixedRs,
      fppaSource,
      tariffSource,
    },
  };
}
