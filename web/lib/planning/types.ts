// What the planning calculations read, what they return, and the plan as it is stored. Types and constants only, so the
// pages can import this file.

export type SeasonChoice = 'normal' | 'lean' | 'high';
/** A month against the plant's Normal month. */
export const SEASON_FACTORS: Record<SeasonChoice, number> = { normal: 1, lean: 0.95, high: 1.1 };

export const BLOCK_KWH_PER_MW = 250;      // 1 MW for 15 minutes
export const MW_TICK = 0.1;               // IEX quantity step
export const MIN_BID_MW = 0.1;
export const PRICE_CAP_RS_MWH = 10_000;   // day-ahead ceiling
/** A test month above this error means the forecast is for planning only, unless someone approves it. */
export const WAPE_GATE = 0.08;
/** Test months needed before SKU quantities may set a plant's level. */
export const MIN_TEST_MONTHS = 4;

export const DEFAULT_SETTINGS = { quantity_buffer: 0.1, price_margin: 0.1, min_day_savings: 0 };

export interface MeterDay { date: string; demand: (number | null)[]; solar: (number | null)[] | null }
export interface BillHeader { month: string; pf: number | null; fppaPct: number | null; edPct: number | null; rebatePct: number | null; billableKva: number | null }
export interface BillTod { month: string; tod: string; slabPct: number | null; rate: number; kvah: number | null }
export interface TodWindow { block: number; tod: string; hours: string; name: string }
export interface StatementDay { date: string; volumeKwh: number; adder: number | null; cssRs: number | null }
export interface PurchaseLine { date: string; cleared: number; kwh: number }
export interface PriceRow { date: string; block: number; price: number; model: string | null }      // ₹/MWh, forecast
export interface ActualPrice { date: string; block: number; price: number }                         // ₹/MWh, cleared
export interface ProductionRow { date: string; sku: string; name: string; uom: string; qty: number; unitKg: number | null; kg: number | null; family?: string | null }
export interface MonthlyHistory { filename: string; unit: 'MWh' | 'kWh' | 't'; rows: { month: string; value: number }[] }

export interface PlantInputs {
  id: number; label: string; name: string;
  connectedMw: number | null;
  days: MeterDay[];                       // ascending
  bills: BillHeader[]; billTod: BillTod[];
  gridSheet: { month: string; kvah: number }[];      // grid units from the plant's own sheet, for months with no bill
  history: MonthlyHistory | null;
}

export interface Note { key: string; value: string; source: string; effect: string }
export interface Landed { perKwh: number; cssPerKwh: number; perDay: number; lossFactor: number; maxError: number; days: number; from: string; to: string; source: string }
export interface BillTerms { month: string | null; pf: number; fppaPct: number; edPct: number; rebatePct: number; billableKva: number | null }

export interface DayLoad { date: string; month: string; kwh: number; usable: boolean; off: boolean }
export interface Plant {
  id: number; label: string; name: string; connectedMw: number | null;
  daily: DayLoad[]; billMonths: { month: string; kwh: number }[];
  normalKwh: number; normalSource: string;
  hints: Record<number, number>; hintSource: string;           // calendar month → ratio to the year's average
  weekday: number[]; typicalKwh: number; offKwh: number;
  shapeWork: number[]; shapeOff: number[]; solarP50: number[]; solarP90: number[]; solarNote: string;
  bill: BillTerms; billTod: BillTod[]; landed: Landed; notes: Note[];
}

export type PlanMode = 'season' | 'production' | 'mw' | 'pct_prev';
export interface PlanSettings { quantity_buffer?: number; price_margin?: number; min_day_savings?: number; fppa_pct?: number; price_model?: string }
export interface PlanInputs {
  mode: PlanMode; off_days: string[]; mw_segments: { mw: number; from: string | null; to: string | null }[];
  pct_prev: number | null; qty: Record<string, number>; settings: PlanSettings; season_choice?: SeasonChoice;
}
export interface KeptDay { kind: 'work' | 'off'; source: string; load_kwh: number; mw: number[]; price: number[] }
export interface Revision {
  from: string; no: number; started_at?: string; by?: string; reason?: string; basis?: string;
  days: Record<string, KeptDay>; base?: Record<string, unknown>;
}
export interface LimitEntry { noc_mw?: number | null; contract_kva?: number | null; noc_valid_to?: string | null }
export interface Limits { noc_mw: number | null; contract_kva: number | null; cd_mw: number | null; contract_confirmed: boolean; block_cap_mw: number; noc_valid_to: string | null }
export interface Settlement { month: string; load_kwh: Record<string, number>; source: string }

export interface PlanBlock {
  date: string; block: number; time: string; bucket: string; kind: 'work' | 'off'; kept: boolean; source: string;
  loadKwh: number; solarKwh: number; avoided: number; p10: number | null; p50: number | null; p90: number | null;
  mw: number; maxPrice: number; clearedKwh: number; deliveredKwh: number; landed: number | null;
  savingsP50: number; savingsP10: number; savingsP90: number; gated: boolean; mayNotClear: boolean;
}
export interface PlanBucket { bucket: string; loadKwh: number; settleKwh: number; solarKwh: number; capKwh: number; keptKwh: number; plannedKwh: number; headroomKwh: number; replacedPct: number | null; gridKwh: number }
export interface PlanDay {
  date: string; kind: 'work' | 'off'; source: string; loadMwh: number; solarMwh: number; bidMwh: number; deliveredMwh: number; gridMwh: number;
  bidBlocks: number; peakMw: number; savingsP50: number; savingsP10: number; savingsP90: number; gated: boolean; kept: boolean;
}
export interface PlanTotals {
  keptBidMwh: number; loadMwh: number; solarMwh: number; bidMwh: number; deliveredMwh: number; gridMwh: number; settleMonth: string; settleLoadMwh: number;
  savingsP50: number; savingsP10: number; savingsP90: number; workDays: number; bidDays: number; replacedPct: number; avgMaxPrice: number;
}
export interface PlanCheck { check: string; ok: boolean; failures: number; detail: string }
export interface PlanFlag { flag: string; detail: string }
export interface Contribution { baseMwh: number; totalMwh: number; families: { family: string; label: string; tonnes: number; kwhPerT: number; mwh: number; share: number }[]; wape: number }
export interface PlanResult {
  plant: string; plantName: string; month: string; season: SeasonChoice; settings: Required<Omit<PlanSettings, 'price_model'>>;
  limits: Limits; blocks: PlanBlock[]; buckets: PlanBucket[]; days: PlanDay[]; totals: PlanTotals; checks: PlanCheck[]; flags: PlanFlag[];
  notes: Note[]; priceSource: string; landed: Landed; settlement: Settlement; revision: { from: string; no: number } | null;
  production: { tonnes: number; familyT: Record<string, number>; contribution: Contribution } | null;
}
