// Settled units: the open-access energy that reaches the plant's meter, from UPSLDC's total share of drawee (C).
//   settled = C × (1 − STU loss) × (1 − wheeling loss)
// UPSLDC's own "after accounting for losses" column is the first step, C × (1 − STU loss); the DISCOM's wheeling
// loss then comes off that. Pure, so the node:test suite can load it.

/** State transmission (STU) loss, as a fraction: 3.18% */
export const STU_LOSS = 0.0318;
/** DISCOM wheeling loss, as a fraction: 3% */
export const WHEELING_LOSS = 0.03;
/** Cross-subsidy surcharge on IEX power, ₹ per settled kWh */
export const CSS_RATE = 0.49;

export interface Settlement {
  /** total share of drawee (C = A + B), MWh */
  total: number;
  /** STU loss, MWh: total × STU loss */
  stuLoss: number;
  /** after STU loss, MWh: total × (1 − STU loss); UPSLDC's "after losses" column */
  afterStu: number;
  /** wheeling loss, MWh: afterStu × wheeling loss */
  wheelingLoss: number;
  /** settled units, MWh: total × (1 − STU loss) × (1 − wheeling loss) */
  settled: number;
}

export function settle(total: number, stu = STU_LOSS, wheeling = WHEELING_LOSS): Settlement {
  const afterStu = total * (1 - stu);
  const settled = afterStu * (1 - wheeling);
  return { total, stuLoss: total - afterStu, afterStu, wheelingLoss: afterStu - settled, settled };
}

/** "3.18%" */
export const pctLabel = (f: number) => `${+(f * 100).toFixed(2)}%`;
/** "0.9682": the factor that keeps what's left after a loss */
export const keepFactor = (f: number) => (1 - f).toFixed(4);

const PERIOD = /^\s*(\d{1,2})\s*hrs?\s*to\s*(\d{1,2})\s*hrs?\s*$/i;

/** "05:00 – 11:00" from UPSLDC's "5 hrs to 11 hrs"; anything else as printed. */
export function periodLabel(p: string): string {
  const m = PERIOD.exec(p);
  if (!m) return p;
  const hh = (s: string) => `${s.padStart(2, '0')}:00`;
  return `${hh(m[1]!)} – ${hh(m[2]!)}`;
}

/** The 15-minute blocks (1–96, block n starts at (n − 1) × 15 min) a UPSLDC time period covers, wrapping past
 *  midnight: "5 hrs to 11 hrs" → 21–44, "23 hrs to 5 hrs" → 93–96 and 1–20. Empty when the period can't be read. */
export function periodBlocks(p: string): number[] {
  const m = PERIOD.exec(p);
  if (!m) return [];
  const from = Number(m[1]) % 24, to = Number(m[2]) % 24;
  const out: number[] = [];
  for (let h = from; out.length < 96; h = (h + 1) % 24) {
    if (out.length && h === to) break;
    for (let q = 0; q < 4; q++) out.push(h * 4 + q + 1);
    if ((h + 1) % 24 === to) break;
  }
  return out;
}

// ---------------------------------------------------------------- realised savings
// For the bill's consumption (open-access) month:
//   Solar cost                = 4.2536 × [B × (1 − STU) × (1 − wheeling)]   (B, UPSLDC's intra-state share, in kWh)
//   CSS                       = 0.49 × [A × (1 − STU) × (1 − wheeling)]     (A, UPSLDC's inter-state share: IEX, in kWh)
//   Base grid ToD consumption = settled units × 1000 / PF                     (per time period, kWh; PF the month's, default 0.998)
//   FPPA cost = grid cost × FPPA;  ED cost = 7.5% × (grid cost + FPPA cost)  (per time period)
//   Grid landed cost          = ToD rate × (1 + FPPA) × (1 + 7.5%)            (per time period, ₹/kWh)
//   Savings                   = Σ(base grid ToD consumption × grid landed cost) − (solar cost + IEX cost)

/** Solar tariff, ₹/kWh */
export const SOLAR_RATE = 4.2536;
/** Power factor the settled units are grossed up by, when no month-specific one is set */
export const POWER_FACTOR = 0.998;

/**
 * Power factor by state and open-access (consumption) month 'YYYY-MM': the same for every plant in the state.
 * A month not listed uses POWER_FACTOR. (August's consumption is on the September bill.)
 */
export const POWER_FACTOR_BY_STATE: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  'Uttar Pradesh': {
    '2026-03': 0.997, '2026-04': 0.998, '2026-05': 0.998, '2026-06': 0.998,
    '2026-07': 0.998, '2026-08': 0.997, '2026-09': 0.997,
  },
};

/** The power factor for a plant's state and open-access month, else POWER_FACTOR. States compare case-insensitively. */
export function powerFactor(state: string | null, month: string): number {
  const key = state ? Object.keys(POWER_FACTOR_BY_STATE).find((k) => k.toLowerCase() === state.trim().toLowerCase()) : undefined;
  return (key ? POWER_FACTOR_BY_STATE[key]![month] : undefined) ?? POWER_FACTOR;
}
/** Electricity duty on the grid tariff, as a fraction: 7.5% */
export const DUTY = 0.075;

export interface SavingsPeriodIn {
  label: string;
  /** total share of drawee (C), MWh */
  total: number;
  /** DISCOM ToD energy rate for the period, ₹/kWh (before duty and FPPA); null when there's no tariff */
  todRate: number | null;
  /** FPPA, % (e.g. −1.52) */
  fppaPct: number;
}

export interface SavingsPeriod extends SavingsPeriodIn {
  /** settled units, MWh */
  settled: number;
  /** base grid ToD consumption, kWh: settled × 1000 / PF */
  baseKwh: number;
  /** grid cost, ₹: baseKwh × ToD rate (energy only) */
  gridCostRs: number | null;
  /** ED cost, ₹: (grid cost + FPPA cost) × ED (7.5%) */
  edCostRs: number | null;
  /** FPPA cost, ₹: grid cost × FPPA % */
  fppaCostRs: number | null;
  /** final grid cost, ₹: grid cost + ED cost + FPPA cost */
  finalGridCostRs: number | null;
  /** final grid cost per base kWh, ₹/kWh: ToD rate × (1 + FPPA) × (1 + ED) */
  landedRate: number | null;
}

export interface RealisedSavings {
  periods: SavingsPeriod[];
  settled: number;
  baseKwh: number;
  /** ₹; all null when a period has no ToD rate */
  gridCostRs: number | null;
  edCostRs: number | null;
  fppaCostRs: number | null;
  finalGridCostRs: number | null;
  /** intra-state share (B), MWh, and the solar units priced: B × (1 − STU) × (1 − wheeling), kWh */
  intra: number;
  solarKwh: number;
  solarCostRs: number;
  /** IEX cost before CSS (the obligation reports), ₹ */
  iexCostRs: number;
  /** inter-state share (A), MWh, and the IEX units settled: A × (1 − STU) × (1 − wheeling), kWh */
  inter: number;
  iexSettledKwh: number;
  /** cross-subsidy surcharge: ₹0.49 × the IEX units settled */
  cssRs: number;
  /** IEX cost + CSS, ₹ */
  iexTotalRs: number;
  /** final grid cost − solar cost − IEX cost incl. CSS, ₹; null without a grid cost */
  savingsRs: number | null;
  /** the grid energy charge the DISCOM actually set off (its cap and window moves applied), ₹ before FPPA and ED, and
   *  what the settled units would have been worth beyond it (gridCostRs − setOffGridRs). With a set-off, the FPPA, ED
   *  and final grid cost are on the set-off; null without one (then every settled unit counts). */
  setOffGridRs: number | null;
  notSetOffRs: number | null;
}

/** Final grid cost per kWh: ToD rate + FPPA (FPPA % of it), then ED on both: ToD rate × (1 + FPPA) × (1 + ED). */
export function landedRate(todRate: number, fppaPct: number): number {
  return todRate * (1 + fppaPct / 100) * (1 + DUTY);
}

/** Grid cost → FPPA cost (FPPA % of grid), ED cost (7.5% of grid + FPPA) and final grid cost (= grid + ED + FPPA). */
export function gridCharges(gridCostRs: number, fppaPct: number) {
  const fppaCostRs = gridCostRs * (fppaPct / 100);
  const edCostRs = (gridCostRs + fppaCostRs) * DUTY;
  return { edCostRs, fppaCostRs, finalGridCostRs: gridCostRs + edCostRs + fppaCostRs };
}

export function realisedSavings({ periods, intra, inter = 0, iexCostRs, pf = POWER_FACTOR, setOffGridRs = null }: {
  periods: SavingsPeriodIn[]; intra: number; inter?: number; iexCostRs: number; pf?: number;
  /** the grid energy charge the DISCOM set off for the month (lib/realised-bill.ts discomSetOff), ₹ */
  setOffGridRs?: number | null;
}): RealisedSavings {
  const rows: SavingsPeriod[] = periods.map((p) => {
    const settled = settle(p.total).settled;
    const baseKwh = (settled * 1000) / pf;
    if (p.todRate == null) return { ...p, settled, baseKwh, gridCostRs: null, edCostRs: null, fppaCostRs: null, finalGridCostRs: null, landedRate: null };
    const gridCostRs = baseKwh * p.todRate;
    return { ...p, settled, baseKwh, gridCostRs, ...gridCharges(gridCostRs, p.fppaPct), landedRate: landedRate(p.todRate, p.fppaPct) };
  });
  const priced = rows.length > 0 && rows.every((r) => r.gridCostRs != null);
  const sum = (k: 'gridCostRs' | 'edCostRs' | 'fppaCostRs' | 'finalGridCostRs') => (priced ? rows.reduce((a, r) => a + r[k]!, 0) : null);
  const gridCostRs = sum('gridCostRs');
  // what the DISCOM set off, at the periods' own FPPA (one % for the month in practice), then ED on both
  const setOff = gridCostRs != null && setOffGridRs != null ? setOffGridRs : null;
  const fppaShare = gridCostRs ? sum('fppaCostRs')! / gridCostRs : 0;
  const offFppa = setOff == null ? null : setOff * fppaShare;
  const offEd = setOff == null ? null : (setOff + offFppa!) * DUTY;
  const finalGridCostRs = setOff == null ? sum('finalGridCostRs') : setOff + offFppa! + offEd!;
  const solarKwh = settle(intra).settled * 1000;
  const solarCostRs = solarKwh * SOLAR_RATE;
  // IEX units settled, as solar: UPSLDC's inter-state share (A) after STU and wheeling losses; CSS is charged on them
  const iexSettledKwh = settle(inter).settled * 1000;
  const cssRs = iexSettledKwh * CSS_RATE;
  const iexTotalRs = iexCostRs + cssRs;
  return {
    periods: rows,
    settled: rows.reduce((a, r) => a + r.settled, 0),
    baseKwh: rows.reduce((a, r) => a + r.baseKwh, 0),
    gridCostRs, edCostRs: setOff == null ? sum('edCostRs') : offEd, fppaCostRs: setOff == null ? sum('fppaCostRs') : offFppa, finalGridCostRs,
    intra, solarKwh, solarCostRs, iexCostRs, inter, iexSettledKwh, cssRs, iexTotalRs,
    savingsRs: finalGridCostRs == null ? null : finalGridCostRs - solarCostRs - iexTotalRs,
    setOffGridRs: setOff, notSetOffRs: setOff == null ? null : gridCostRs! - setOff,
  };
}

// ---------------------------------------------------------------- ToD season
// From September the grid is priced on the winter ToD slots, whatever layout the tariff rows carry:
//   off-peak 23:00–05:00 (blocks 93–96, 1–20) · normal 05:00–17:00 (21–68) · peak 17:00–23:00 (69–92)
// April to August keep the tariff's own (summer) layout.

export type TodSlot = 'off-peak' | 'normal' | 'peak';

/** Months (1–12) priced on the winter ToD slots: September to March. */
export const isWinterMonth = (month: string) => { const m = Number(month.slice(5, 7)); return m >= 9 || m <= 3; };

export function winterSlot(block: number): TodSlot {
  if (block >= 21 && block <= 68) return 'normal';
  if (block >= 69 && block <= 92) return 'peak';
  return 'off-peak';
}

/** "off_peak_1", "OFFPEAK", "Peak" → the slot it names; null when it names none. */
export function slotOf(tod: string | null): TodSlot | null {
  const t = (tod ?? '').toLowerCase().replace(/[^a-z]/g, '');
  if (t.startsWith('offpeak')) return 'off-peak';
  if (t.startsWith('peak')) return 'peak';
  if (t.startsWith('normal')) return 'normal';
  return null;
}

export interface TariffBlockIn { block: number; tod: string | null; baseRate: number | null; fppcaPct: number }

/** The tariff re-laid on the winter slots: each block takes the average rate the tariff gives its slot. Blocks
 *  whose slot the tariff has no rate for keep their own row. */
export function toWinterSlots<T extends TariffBlockIn>(tariff: T[]): T[] {
  const bySlot = new Map<TodSlot, { rate: number; fppca: number; n: number }>();
  for (const t of tariff) {
    const s = slotOf(t.tod);
    if (!s || t.baseRate == null) continue;
    const a = bySlot.get(s) ?? { rate: 0, fppca: 0, n: 0 };
    a.rate += t.baseRate; a.fppca += t.fppcaPct; a.n += 1;
    bySlot.set(s, a);
  }
  return tariff.map((t) => {
    const s = winterSlot(t.block);
    const a = bySlot.get(s);
    return a ? { ...t, tod: s, baseRate: a.rate / a.n, fppcaPct: a.fppca / a.n } : t;
  });
}

// ---------------------------------------------------------------- FPPA overrides
// FPPA % the tariff data doesn't have (or has wrong), by state and month: the same for every plant (every DISCOM)
// in the state. These win over the tariff for that exact month only; they don't carry into later months.
// Add a month as 'YYYY-MM': percent.
export const FPPA_OVERRIDES: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  // by the month the page calls the bill (the consumption month): e.g. '2026-08' prices the August 2026 bill
  'Uttar Pradesh': {
    '2026-02': -2.42, '2026-03': 2.14, '2026-04': -1.52, '2026-05': 10, '2026-06': -4.43,
    '2026-07': -2.92, '2026-08': -7.93, '2026-09': -5.24, '2026-10': -9.17, '2026-11': -3.32,
  },
};

/** The FPPA % set here for a state's month, or null. State names compare case-insensitively. */
export function fppaOverride(state: string | null, month: string): number | null {
  if (!state) return null;
  const key = Object.keys(FPPA_OVERRIDES).find((k) => k.toLowerCase() === state.trim().toLowerCase());
  const v = key ? FPPA_OVERRIDES[key]![month] : undefined;
  return typeof v === 'number' ? v : null;
}

// ---------------------------------------------------------------- ToD settlement (units)
// IEX (A) and solar (B) from the OA month, after STU and wheeling losses, set against the consumption month's
// metered demand in the same UPSLDC time period. Each period sits in the ToD slot it starts in, for the month the
// bill is issued (the same start-slot rule the grid cost uses, never averaged).

/** "OFF_PEAK_1" → "off-peak", "Normal" → "normal": a tariff row's ToD name for display. */
export const todName = (tod: string | null) =>
  (tod ?? '').replace(/_\d+$/, '').replace(/_/g, '-').toLowerCase().replace(/^offpeak$/, 'off-peak');

export interface SlotTariffIn { block: number; tod: string | null; baseRate: number | null }

/** The ToD slot a UPSLDC period starts in, and whether it runs into another slot (`mixed`). */
export function periodSlot(timePeriod: string, tariff: SlotTariffIn[]): { slot: TodSlot | null; tod: string; mixed: boolean } {
  const byBlock = new Map(tariff.map((t) => [t.block, t]));
  const rows = periodBlocks(timePeriod).map((b) => byBlock.get(b)).filter((t) => t != null);
  if (!rows.length) return { slot: null, tod: '', mixed: false };
  const first = rows[0]!;
  const key = (t: SlotTariffIn) => slotOf(t.tod) ?? todName(t.tod);
  return { slot: slotOf(first.tod), tod: todName(first.tod), mixed: rows.some((t) => key(t) !== key(first)) };
}

export interface SettlementRowIn { time_period: string; inter_state_schedule_mwh: number | null; intra_state_share_mwh: number | null; total_share_mwh: number | null }

export interface SettlementFigures {
  /** UPSLDC A, B and C, MWh */
  aMwh: number; bMwh: number; cMwh: number;
  stuLossKwh: number; wheelingLossKwh: number; lossKwh: number;
  /** A and B after STU and wheeling losses, kWh */
  iexKwh: number; solarKwh: number; settledKwh: number;
  /** settled ÷ PF, kVAh */
  baseKvah: number;
  /** metered demand in the consumption month over the period's blocks, kWh */
  demandKwh: number;
  /** demand left for the grid after the settled units, and settled units beyond demand, kWh. A slot's (and the
   *  total's) are settled on the slot's sums; a period's are its own, for display */
  gridKwh: number; excessKwh: number;
  /** the excess split IEX first: IEX is set against demand before solar, so excess IEX = max(0, IEX − demand) and
   *  the rest of the excess is solar */
  excessIexKwh: number; excessSolarKwh: number;
  /** settled units that met demand: settled − excess */
  iexUsedKwh: number; solarUsedKwh: number;
  /** settled − demand (signed: negative is grid) */
  netKwh: number;
}

export interface SettlementPeriod extends SettlementFigures {
  /** `slot`: the ToD slot it starts in, or (windowSettlement) the bill window it goes to */
  label: string; blocks: number[]; hours: number; slot: string | null; tod: string; mixed: boolean;
}
export interface SettlementSlot extends SettlementFigures {
  /** 'off-peak' | 'normal' | 'peak', or (windowSettlement) the bill window, "05:00–11:00"; 'other' for neither */
  slot: string; hours: number; periods: string[];
  /** a bill window's ToD name ("Normal") and its blocks (1–96) */
  name?: string | null; blocks?: number[];
}
export interface TodSettlement { periods: SettlementPeriod[]; slots: SettlementSlot[]; total: SettlementFigures; pf: number }

const num = (v: number | null | undefined) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
export const zeroFigures = (): SettlementFigures => ({ aMwh: 0, bMwh: 0, cMwh: 0, stuLossKwh: 0, wheelingLossKwh: 0, lossKwh: 0,
  iexKwh: 0, solarKwh: 0, settledKwh: 0, baseKvah: 0, demandKwh: 0, gridKwh: 0, excessKwh: 0,
  excessIexKwh: 0, excessSolarKwh: 0, iexUsedKwh: 0, solarUsedKwh: 0, netKwh: 0 });

/** Grid, excess and the IEX-first split for a slot's (or period's) settled units against its demand. */
export function settleAgainst(iexKwh: number, solarKwh: number, demandKwh: number) {
  const settledKwh = iexKwh + solarKwh;
  const excessKwh = Math.max(0, settledKwh - demandKwh);
  const excessIexKwh = Math.max(0, iexKwh - demandKwh);
  const excessSolarKwh = excessKwh - excessIexKwh;
  return {
    gridKwh: Math.max(0, demandKwh - settledKwh), excessKwh, excessIexKwh, excessSolarKwh,
    iexUsedKwh: iexKwh - excessIexKwh, solarUsedKwh: solarKwh - excessSolarKwh, netKwh: settledKwh - demandKwh,
  };
}
/**
 * A ToD slot's metered month, netted the way the bill settles a slot: the month's IEX, solar and banking against
 * the month's consumption in the slot, not 15 minutes at a time. IEX first, then solar (settleAgainst); banking was
 * only ever drawn to meet demand, so it stays as drawn and the rest is set against what's left. `blockGridKwh`, the
 * grid summed block by block, gives what the netting saves: surplus solar (or IEX) at one time of day covering grid
 * at another in the same slot.
 */
export function netMeteredSlot({ demandKwh, iexKwh, solarKwh, bankKwh, blockGridKwh }: {
  demandKwh: number; iexKwh: number; solarKwh: number; bankKwh: number; blockGridKwh: number;
}) {
  const s = settleAgainst(iexKwh, solarKwh, Math.max(0, demandKwh - bankKwh));
  return { ...s, demandKwh, iexKwh, solarKwh, bankKwh, blockGridKwh, offsetKwh: Math.max(0, blockGridKwh - s.gridKwh) };
}
export type NettedSlot = ReturnType<typeof netMeteredSlot>;

const FIGURE_KEYS = Object.keys(zeroFigures()) as (keyof SettlementFigures)[];
export function addFigures(a: SettlementFigures, b: SettlementFigures): void {
  for (const k of FIGURE_KEYS) a[k] += b[k];
}
const SLOT_ORDER: (TodSlot | 'other')[] = ['off-peak', 'normal', 'peak', 'other'];

/**
 * Per UPSLDC period: settled IEX = A × (1 − STU) × (1 − wheeling) × 1000, settled solar the same on B, base kVAh =
 * settled ÷ PF, demand = Σ the consumption month's metered kWh over the period's blocks. Periods roll up by the
 * ToD slot each starts in, and the bill settles per slot: grid = max(0, demand − settled), excess = max(0, settled −
 * demand) on the slot's sums, so periods in one slot net against each other but slots never do. Excess is split
 * IEX first (settleAgainst). The total is the sum of the slots.
 * `demandByBlock[i]` is block i + 1's kWh summed over the month.
 */
export function todSettlement({ rows, demandByBlock, tariff, pf = POWER_FACTOR }: {
  rows: SettlementRowIn[]; demandByBlock: number[]; tariff: SlotTariffIn[]; pf?: number;
}): TodSettlement {
  const k = (1 - STU_LOSS) * (1 - WHEELING_LOSS);
  const periods: SettlementPeriod[] = rows.map((r) => {
    const aMwh = num(r.inter_state_schedule_mwh), bMwh = num(r.intra_state_share_mwh);
    const cMwh = r.total_share_mwh == null ? aMwh + bMwh : num(r.total_share_mwh);
    const s = settle(cMwh);
    const iexKwh = aMwh * k * 1000, solarKwh = bMwh * k * 1000, settledKwh = iexKwh + solarKwh;
    const blocks = periodBlocks(r.time_period);
    const demandKwh = blocks.reduce((a, b) => a + num(demandByBlock[b - 1]), 0);
    const ps = periodSlot(r.time_period, tariff);
    return {
      label: r.time_period, blocks, hours: blocks.length / 4, ...ps,
      aMwh, bMwh, cMwh, stuLossKwh: s.stuLoss * 1000, wheelingLossKwh: s.wheelingLoss * 1000, lossKwh: cMwh * 1000 - settledKwh,
      iexKwh, solarKwh, settledKwh, baseKvah: settledKwh / pf,
      demandKwh, ...settleAgainst(iexKwh, solarKwh, demandKwh),
    };
  });
  const total = zeroFigures();
  const bySlot = new Map<string, SettlementSlot>();
  for (const p of periods) {
    const key = p.slot ?? 'other';
    const s = bySlot.get(key) ?? { ...zeroFigures(), slot: key, hours: 0, periods: [] };
    addFigures(s, p); s.hours += p.hours; s.periods.push(p.label);
    bySlot.set(key, s);
  }
  // settled per slot: periods in a slot net against each other
  const slots = SLOT_ORDER.map((s) => bySlot.get(s)).filter((s): s is SettlementSlot => s != null)
    .map((s) => ({ ...s, ...settleAgainst(s.iexKwh, s.solarKwh, s.demandKwh) }));
  for (const s of slots) addFigures(total, s);
  return { periods, slots, total, pf };
}

/** Settled IEX and solar kWh spread evenly over each period's blocks: [iex, solar], 96 values each (month totals
 *  per block of the day). Divide by the days and × 4 for the average kW. */
export function settledByBlock(periods: SettlementPeriod[]): { iex: number[]; solar: number[] } {
  const iex = new Array<number>(96).fill(0), solar = new Array<number>(96).fill(0);
  for (const p of periods) {
    if (!p.blocks.length) continue;
    for (const b of p.blocks) { iex[b - 1]! += p.iexKwh / p.blocks.length; solar[b - 1]! += p.solarKwh / p.blocks.length; }
  }
  return { iex, solar };
}

/** IEX cost per settled IEX kWh, CSS included: the OA month's IEX cost (obligation reports, before CSS) ÷ the IEX
 *  units settled, + ₹0.49 CSS. Null when nothing was settled. Prices excess IEX: power paid for but not consumed. */
export function iexSettledRate(iexCostRs: number, iexSettledKwh: number): number | null {
  return iexSettledKwh > 0 ? iexCostRs / iexSettledKwh + CSS_RATE : null;
}
