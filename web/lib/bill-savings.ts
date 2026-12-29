// Realised savings from the DISCOM bill. Pure, so the node:test suite can load it.
//
// Month chain: OA month M (IEX and solar bought) → consumption month M+1 → the PVVNL Open Access Adjustment Bill for
// M+1, issued in M+2 (electricity_bill_reading, read from the bill by sync/bill_reader.py).
//
//   1. UPSLDC → bill. The bill's "OA units at periphery" for a ToD slot = UPSLDC's total share (C = A + B) of the
//      periods the DISCOM puts in that slot × (1 − STU loss). A UPSLDC period goes to the bill slot it overlaps
//      most; a tie goes to the slot it starts in (19–03 → 17–23).
//   2. IEX trades → UPSLDC. Each block's purchased kWh × (1 − that week's CTU loss) summed over a UPSLDC period ≈
//      UPSLDC's inter-state share (A) for it. Each day's trades are checked against the obligation report's
//      "Total Trade" volume.
//   3. Settlement, per bill slot. IEX and solar reaching the plant, kVAh = A (or B) × (1 − STU) × (1 − line loss) ÷ PF,
//      the line loss and PF the bill's. Settled as the DISCOM does (lib/oa-buckets.ts billBuckets): each slot's OA is
//      capped at its consumption in the OA month (the rest, "extra purchased", lapses), IEX is set off first, then
//      solar, and a slot's leftover is credited to other slots of the month at the ToD rate ratio; what's left of the
//      slot's consumption is billed from the grid (checked against the bill).
//   4. Costs. Actual = the bill (without arrears and late payment surcharge) + IEX (obligation reports + CSS on the
//      IEX units settled) + solar: generation B × ₹3.39, STU transmission ₹0.3075/kWh on B, and wheeling ₹0.9318/kWh
//      on B × (1 − STU loss), both after the 50% solar waiver (IEX pays neither here; A65 savings working, Annexure 1).
//      All from the grid = the same bill with
//      every slot's whole consumption billed at its rate: energy, then FPPA on energy + fixed (+ minimum; the DISCOM
//      leaves excess demand charges out of this base), ED on that + FPPA (none when the bill charges ₹0 ED), the
//      due-date rebate on the same. Savings = all-grid − actual.

import { CSS_RATE, STU_LOSS, periodBlocks, settleAgainst } from './settled.ts';
import { billBuckets } from './oa-buckets.ts';

/** Solar generation price, ₹/kWh generated (UPSLDC's intra-state share B is the generation scheduled to the plant) */
export const SOLAR_GEN_RATE = 3.39;
/** Open access charges on solar, ₹/kWh generated, before the waiver: DISCOM wheeling and STU transmission */
export const SOLAR_WHEELING_RATE = 0.9318;
export const SOLAR_STU_RATE = 0.3075;
/** Share of the wheeling and STU charges solar pays (50% waiver) */
export const SOLAR_CHARGE_SHARE = 0.5;

export interface BillTodIn {
  tod: number;
  hours: string | null;                 // "05 to 11"
  consumption_kvah: number | null;
  oa_periphery_kwh: number | null;
  available_kvah: number | null;
  extra_prev_kvah: number | null;
  /** the slot's consumption in the OA month: the cap on its OA (older readings may not have it) */
  prev_kvah?: number | null;
  adjusted_kvah: number | null;
  billable_kvah: number | null;
  slab_pct: number | null;
  rate: number | null;
  amount_rs: number | null;
}

export interface BillHeaderIn {
  line_loss_pct: number | null; power_factor: number | null;
  fppa_pct: number | null; ed_pct: number | null; rebate_pct: number | null;
  energy_rs: number | null; fixed_rs: number | null; minimum_rs: number | null; excess_demand_rs: number | null;
  low_pf_rs: number | null; ed_rs: number | null; fppa_rs: number | null; rebate_rs: number | null;
  lpsc_rs: number | null; arrear_rs: number | null; net_payable_rs: number | null;
}

export interface UpsldcRowIn {
  time_period: string;
  inter_state_schedule_mwh: number | null;
  intra_state_share_mwh: number | null;
  total_share_mwh: number | null;
  total_share_after_losses_mwh: number | null;
}

/** IEX purchases over the OA month by 15-minute block of the day: kWh bought and kWh after each day's CTU loss. */
export interface BlockBuyIn { block: number; kwh: number; afterCtuKwh: number }
/** One day's IEX purchases (trades) and the obligation report's traded volume for it, kWh (null: no report). */
export interface DayBuyIn { date: string; tradeKwh: number; reportKwh: number | null }

const n = (v: number | null | undefined) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
/** Within 0.5% (or 1 kWh): a reconciliation step agrees. */
export const AGREES = 0.005;
const agrees = (ours: number, theirs: number) => Math.abs(ours - theirs) <= Math.max(1, Math.abs(theirs) * AGREES);

/** The blocks of a bill slot's hours, "05 to 11" → 21–44 (wrapping past midnight). Empty when unreadable. */
export function slotBlocks(hours: string | null): number[] {
  const m = /(\d{1,2})\D+?(\d{1,2})/.exec(hours ?? '');
  return m ? periodBlocks(`${Number(m[1])} hrs to ${Number(m[2])} hrs`) : [];
}

/** The bill slot (its `tod`) a UPSLDC period goes to: the one it overlaps most, a tie to the one it starts in. */
export function slotForPeriod(timePeriod: string, slots: { tod: number; hours: string | null }[]): number | null {
  const blocks = periodBlocks(timePeriod);
  if (!blocks.length) return null;
  let best: { tod: number; overlap: number; starts: boolean } | null = null;
  for (const s of slots) {
    const sb = new Set(slotBlocks(s.hours));
    const overlap = blocks.filter((b) => sb.has(b)).length;
    const starts = sb.has(blocks[0]!);
    if (overlap > 0 && (!best || overlap > best.overlap || (overlap === best.overlap && starts && !best.starts))) best = { tod: s.tod, overlap, starts };
  }
  return best?.tod ?? null;
}

export interface PeriodCheck {
  label: string; tod: number | null;
  /** UPSLDC A, kWh */
  upsldcIexKwh: number;
  /** trades over the period's blocks, kWh, before and after CTU loss */
  tradeKwh: number; tradeAfterCtuKwh: number;
  diffKwh: number; ok: boolean;
}

export interface BillSlot {
  tod: number; hours: string | null; label: string; periods: string[];
  consumptionKvah: number;
  /** UPSLDC's inter-state (A, IEX) and intra-state (B, solar) shares mapped to the slot, kWh before losses */
  aKwh: number; bKwh: number;
  /** bill: OA units at periphery, kWh; ours from UPSLDC: C × (1 − STU) */
  billPeripheryKwh: number; upsldcPeripheryKwh: number; peripheryOk: boolean;
  /** IEX and solar reaching the plant, kVAh, and OA carried in from the month before */
  iexKvah: number; solarKvah: number; carriedKvah: number;
  iexUsedKvah: number; solarUsedKvah: number; carriedUsedKvah: number;
  excessIexKvah: number; excessSolarKvah: number;
  /** OA over the slot's OA-month consumption (lapsed), and leftover credited to (out) or from (in) other slots: in
   *  is already in iexUsedKvah / solarUsedKvah, as the source it came from */
  overCapKvah: number; movedOutKvah: number; movedInKvah: number;
  /** what's left for the grid: ours, and the bill's billable units */
  gridKvah: number; billGridKvah: number; gridOk: boolean;
  slabPct: number | null; rate: number | null;
  /** ₹, before FPPA and ED: the grid units billed, and the whole consumption at the slot's rate */
  gridRs: number; allGridRs: number;
  /** ₹ per kVAh with FPPA and ED */
  landedRate: number | null;
  /** IEX and solar cost apportioned to the slot (IEX by its IEX units, solar by its solar units), ₹ */
  iexRs: number; solarRs: number;
  /** grid avoided × landed rate − the slot's IEX and solar cost, ₹ */
  savingsRs: number;
}

export interface BillCharges {
  energyRs: number; fixedRs: number; minimumRs: number; excessDemandRs: number; lowPfRs: number;
  fppaRs: number; edRs: number;
  /** energy + fixed + minimum + excess demand + low PF + FPPA + ED: the bill without arrears and late payment */
  totalRs: number;
  rebateRs: number;
  /** after the due-date rebate */
  totalAfterRebateRs: number;
}

export interface BillSavings {
  slots: BillSlot[];
  periods: PeriodCheck[];
  days: DayBuyIn[];
  /** days the trades and the obligation report differ by more than 0.5%, or with no report */
  dayMismatches: DayBuyIn[];
  lineLoss: number; pf: number; stu: number;
  actual: BillCharges;
  allGrid: BillCharges;
  iex: { costRs: number; settledKwh: number; cssRs: number; totalRs: number };
  /** generation (B) × the generation price, plus wheeling and STU charges on it after the 50% waiver */
  solar: { settledKwh: number; generationKwh: number; generationRs: number; wheelingRs: number; stuRs: number; costRs: number };
  /** the bill + IEX + solar, ₹; before and after the rebate */
  actualTotalRs: number; actualTotalAfterRebateRs: number;
  savingsRs: number; savingsAfterRebateRs: number;
  /** savings as a fraction of the all-grid bill */
  savingsPct: number | null;
  checks: { upsldcToBill: boolean; tradesToUpsldc: boolean; gridToBill: boolean };
}

/** Bill charges for a given energy charge, by the bill's own formulas. */
/** The ED rate as a fraction; 0 when the bill prints ₹0 ED (some units are exempt), so all-grid adds none either. */
export const edRate = (h: BillHeaderIn) => (h.ed_rs === 0 ? 0 : n(h.ed_pct) / 100);

export function billCharges(energyRs: number, h: BillHeaderIn): BillCharges {
  const fixedRs = n(h.fixed_rs), minimumRs = n(h.minimum_rs), excessDemandRs = n(h.excess_demand_rs), lowPfRs = n(h.low_pf_rs);
  const base = energyRs + fixedRs + minimumRs;   // FPPA, ED and rebate base: excess demand is left out (as billed)
  const fppaRs = base * n(h.fppa_pct) / 100;
  const edRs = (base + fppaRs) * edRate(h);
  const rebateRs = (base + fppaRs) * n(h.rebate_pct) / 100;
  const totalRs = base + excessDemandRs + lowPfRs + fppaRs + edRs;
  return { energyRs, fixedRs, minimumRs, excessDemandRs, lowPfRs, fppaRs, edRs, totalRs, rebateRs, totalAfterRebateRs: totalRs - rebateRs };
}

/** The bill as printed (its own FPPA, ED and rebate amounts; arrears and late payment left out). */
export function printedCharges(h: BillHeaderIn): BillCharges {
  const c = billCharges(n(h.energy_rs), h);
  const fppaRs = h.fppa_rs ?? c.fppaRs, edRs = h.ed_rs ?? c.edRs, rebateRs = h.rebate_rs != null ? Math.abs(h.rebate_rs) : c.rebateRs;
  const totalRs = c.energyRs + c.fixedRs + c.minimumRs + c.excessDemandRs + c.lowPfRs + fppaRs + edRs;
  return { ...c, fppaRs, edRs, rebateRs, totalRs, totalAfterRebateRs: totalRs - rebateRs };
}

export function billSavings({ header, tod, upsldc, blocks, days, iexCostRs, stu = STU_LOSS, solarRate = SOLAR_GEN_RATE }: {
  header: BillHeaderIn; tod: BillTodIn[]; upsldc: UpsldcRowIn[]; blocks: BlockBuyIn[]; days: DayBuyIn[];
  iexCostRs: number; stu?: number; solarRate?: number;
}): BillSavings {
  const lineLoss = n(header.line_loss_pct) / 100;
  const pf = header.power_factor && header.power_factor > 0 ? header.power_factor : 1;
  const toKvah = (mwh: number) => (mwh * 1000 * (1 - stu) * (1 - lineLoss)) / pf;
  const fppa = n(header.fppa_pct) / 100, ed = edRate(header);
  const slotsIn = [...tod].sort((a, b) => a.tod - b.tod);

  // UPSLDC periods → bill slots, and the trades over each period
  const byBlock = new Map(blocks.map((b) => [b.block, b]));
  const periods: PeriodCheck[] = upsldc.map((r) => {
    const pb = periodBlocks(r.time_period);
    const tradeKwh = pb.reduce((a, b) => a + n(byBlock.get(b)?.kwh), 0);
    const tradeAfterCtuKwh = pb.reduce((a, b) => a + n(byBlock.get(b)?.afterCtuKwh), 0);
    const upsldcIexKwh = n(r.inter_state_schedule_mwh) * 1000;
    return { label: r.time_period, tod: slotForPeriod(r.time_period, slotsIn), upsldcIexKwh, tradeKwh, tradeAfterCtuKwh,
      diffKwh: tradeAfterCtuKwh - upsldcIexKwh, ok: agrees(tradeAfterCtuKwh, upsldcIexKwh) };
  });

  const iexKwhTotal = upsldc.reduce((a, r) => a + n(r.inter_state_schedule_mwh), 0) * 1000 * (1 - stu) * (1 - lineLoss);
  const solarKwhTotal = upsldc.reduce((a, r) => a + n(r.intra_state_share_mwh), 0) * 1000 * (1 - stu) * (1 - lineLoss);
  const cssRs = iexKwhTotal * CSS_RATE;
  const iexTotalRs = iexCostRs + cssRs;
  const solarGenKwh = upsldc.reduce((a, r) => a + n(r.intra_state_share_mwh), 0) * 1000;
  const solarGenRs = solarGenKwh * solarRate;
  // STU transmission on the whole generation; wheeling on what reaches the DISCOM's network, after the STU loss
  const solarWheelingRs = solarGenKwh * (1 - stu) * SOLAR_WHEELING_RATE * SOLAR_CHARGE_SHARE;
  const solarStuRs = solarGenKwh * SOLAR_STU_RATE * SOLAR_CHARGE_SHARE;
  const solarCostRs = solarGenRs + solarWheelingRs + solarStuRs;

  // the DISCOM's settlement: cap, IEX then solar, leftovers credited to other slots (lib/oa-buckets.ts)
  const settled = new Map(billBuckets({ tod: slotsIn, rows: upsldc, lineLossPct: header.line_loss_pct, pf, stu })
    .buckets.filter((b) => b.tod !== 0).map((b) => [b.tod, b]));

  const slots: BillSlot[] = slotsIn.map((t) => {
    const rows = upsldc.filter((_, i) => periods[i]!.tod === t.tod);
    const a = rows.reduce((s, r) => s + n(r.inter_state_schedule_mwh), 0);
    const b = rows.reduce((s, r) => s + n(r.intra_state_share_mwh), 0);
    const c = rows.reduce((s, r) => s + (r.total_share_mwh ?? n(r.inter_state_schedule_mwh) + n(r.intra_state_share_mwh)), 0);
    const upsldcPeripheryKwh = rows.some((r) => r.total_share_after_losses_mwh != null)
      ? rows.reduce((s, r) => s + (r.total_share_after_losses_mwh ?? 0), 0) * 1000 : c * 1000 * (1 - stu);
    const consumptionKvah = n(t.consumption_kvah);
    const iexKvah = toKvah(a), solarKvah = toKvah(b);
    const bk = settled.get(t.tod);
    const s = bk
      ? { iexUsedKwh: bk.iexUsedKwh + bk.movedInIexKwh, solarUsedKwh: bk.solarUsedKwh + bk.bankUsedKwh + bk.movedInSolarKwh,
          excessIexKwh: bk.iexLeftKwh, excessSolarKwh: bk.solarLeftKwh + bk.bankLeftKwh, gridKwh: bk.gridKwh }
      : settleAgainst(iexKvah, solarKvah, consumptionKvah);
    const billGridKvah = n(t.billable_kvah);
    const rate = t.rate;
    const landed = rate == null ? null : rate * (1 + fppa) * (1 + ed);
    const iexRs = iexKwhTotal > 0 ? iexTotalRs * (a * 1000 * (1 - stu) * (1 - lineLoss)) / iexKwhTotal : 0;
    const solarRs = solarKwhTotal > 0 ? solarCostRs * (b * 1000 * (1 - stu) * (1 - lineLoss)) / solarKwhTotal : 0;
    return {
      tod: t.tod, hours: t.hours, label: `TOD-${t.tod}${t.hours ? ` (${t.hours})` : ''}`, periods: rows.map((r) => r.time_period),
      consumptionKvah, aKwh: a * 1000, bKwh: b * 1000, billPeripheryKwh: n(t.oa_periphery_kwh), upsldcPeripheryKwh,
      peripheryOk: agrees(upsldcPeripheryKwh, n(t.oa_periphery_kwh)),
      // nothing is carried in: what the bill calls extra purchased is OA over the cap, and lapses
      iexKvah, solarKvah, carriedKvah: 0, carriedUsedKvah: 0,
      iexUsedKvah: s.iexUsedKwh, solarUsedKvah: s.solarUsedKwh, excessIexKvah: s.excessIexKwh, excessSolarKvah: s.excessSolarKwh,
      overCapKvah: bk?.overCapKwh ?? 0, movedOutKvah: bk?.movedOutKwh ?? 0, movedInKvah: bk?.movedInKwh ?? 0,
      gridKvah: s.gridKwh, billGridKvah, gridOk: agrees(s.gridKwh, billGridKvah),
      slabPct: t.slab_pct, rate,
      gridRs: billGridKvah * n(rate), allGridRs: consumptionKvah * n(rate),
      landedRate: landed, iexRs, solarRs,
      savingsRs: landed == null ? 0 : (consumptionKvah - billGridKvah) * landed - iexRs - solarRs,
    };
  });

  const actual = printedCharges(header);
  const allGrid = billCharges(slots.reduce((a, s) => a + s.allGridRs, 0), header);
  const actualTotalRs = actual.totalRs + iexTotalRs + solarCostRs;
  const actualTotalAfterRebateRs = actual.totalAfterRebateRs + iexTotalRs + solarCostRs;
  const dayMismatches = days.filter((d) => d.reportKwh == null || !agrees(d.tradeKwh, d.reportKwh));
  return {
    slots, periods, days, dayMismatches, lineLoss, pf, stu,
    actual, allGrid,
    iex: { costRs: iexCostRs, settledKwh: iexKwhTotal, cssRs, totalRs: iexTotalRs },
    solar: { settledKwh: solarKwhTotal, generationKwh: solarGenKwh, generationRs: solarGenRs, wheelingRs: solarWheelingRs, stuRs: solarStuRs, costRs: solarCostRs },
    actualTotalRs, actualTotalAfterRebateRs,
    savingsRs: allGrid.totalRs - actualTotalRs,
    savingsAfterRebateRs: allGrid.totalAfterRebateRs - actualTotalAfterRebateRs,
    savingsPct: allGrid.totalRs > 0 ? (allGrid.totalRs - actualTotalRs) / allGrid.totalRs : null,
    checks: {
      upsldcToBill: slots.length > 0 && slots.every((s) => s.peripheryOk),
      tradesToUpsldc: periods.length > 0 && periods.every((p) => p.ok),
      gridToBill: slots.length > 0 && slots.every((s) => s.gridOk),
    },
  };
}
