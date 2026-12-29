// Annual electricity summary: a plant's read DISCOM bills over a financial year (April to March), added up.
// Each bill sits in the month its power was consumed (electricity_bill_reading.consumption_month); its figures are
// the ones Savings & bill shows for that month (lib/queries/bill-reading.ts loadDiscomBill). Arrears and late
// payment are left out: they belong to other months. A month with no read bill is left out of the totals and marked.
// Pure, so the node:test suite can load it.
import { printedCharges, type BillHeaderIn, type BillSavings, type BillTodIn } from './bill-savings.ts';
import { addMonths } from './bill-month.ts';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-27" */
export type Fy = string;

/** The financial year a month ('YYYY-MM') falls in: April 2026 to March 2027 is "2026-27". */
export function fyOf(month: string): Fy {
  const y = Number(month.slice(0, 4));
  const start = Number(month.slice(5, 7)) >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

export const isFy = (s: unknown): s is Fy => {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}$/.test(s)) return false;
  return (Number(s.slice(0, 4)) + 1) % 100 === Number(s.slice(5, 7));
};

/** The 12 consumption months of a financial year, April to March. */
export function fyMonths(fy: Fy): string[] {
  const start = `${fy.slice(0, 4)}-04`;
  return Array.from({ length: 12 }, (_, i) => addMonths(start, i));
}

/** "FY 2026-27" */
export const fyLabel = (fy: Fy) => `FY ${fy}`;
/** "Apr 2026 – Mar 2027" */
export const fyRange = (fy: Fy) => `Apr ${fy.slice(0, 4)} – Mar ${Number(fy.slice(0, 4)) + 1}`;
/** "Apr 2026", "Apr – Nov 2026", "Dec 2026 – Mar 2027" */
export function monthSpan(from: string, to: string): string {
  const a = `${MON[Number(from.slice(5, 7)) - 1]}`, b = `${MON[Number(to.slice(5, 7)) - 1]} ${to.slice(0, 4)}`;
  if (from === to) return b;
  return from.slice(0, 4) === to.slice(0, 4) ? `${a} – ${b}` : `${a} ${from.slice(0, 4)} – ${b}`;
}
export const shortMonth = (m: string) => MON[Number(m.slice(5, 7)) - 1]!;

export interface Charges {
  energyRs: number; fixedRs: number; minimumRs: number; excessDemandRs: number; lowPfRs: number;
  fppaRs: number; edRs: number;
  /** the bill as printed, without arrears and late payment */
  totalRs: number;
  rebateRs: number;
}

/** One read bill, as the annual summary uses it. */
export interface AnnualBill {
  month: string;
  kind: 'oa_adjustment' | 'other';
  status: 'read' | 'needs_review' | 'corrected';
  /** the ToD slots' consumption, kVAh; null when the bill has no ToD table */
  consumptionKvah: number | null;
  /** billed from the grid after the OA set-off (the slots' billable kVAh) */
  gridKvah: number | null;
  demandKva: number | null; fixedRate: number | null;
  fppaPct: number | null; edPct: number | null; rebatePct: number | null;
  charges: Charges;
  /** null when the bill isn't an OA adjustment bill or its OA month couldn't be priced */
  iex: { kwh: number; rs: number } | null;
  solar: { kwh: number; rs: number } | null;
  allGridRs: number | null;
  savingsRs: number | null;
  /** an OA adjustment bill with no UPSLDC account for its OA month: IEX and solar aren't priced */
  noUpsldc: boolean;
  /** the energy charge wasn't read off the bill, so its total can't be built: shown, but left out of the totals */
  incomplete: boolean;
}

export interface AnnualBillIn {
  reading: BillHeaderIn & {
    consumption_month: string; kind: AnnualBill['kind']; status: AnnualBill['status'];
    billable_demand_kva: number | null; fixed_rate_per_kva: number | null;
  };
  tod: BillTodIn[];
  savings: BillSavings | null;
  noUpsldc: boolean;
}

const sumOrNull = (xs: (number | null | undefined)[]) => {
  const v = xs.filter((x): x is number => x != null && Number.isFinite(x));
  return v.length ? v.reduce((a, x) => a + x, 0) : null;
};

/** A read bill (loadDiscomBill with basis 'bill') as an AnnualBill. */
export function annualBill(d: AnnualBillIn): AnnualBill {
  const r = d.reading, s = d.savings;
  const c = printedCharges(r);
  return {
    month: r.consumption_month, kind: r.kind, status: r.status,
    consumptionKvah: sumOrNull(d.tod.map((t) => t.consumption_kvah)),
    gridKvah: sumOrNull(d.tod.map((t) => t.billable_kvah)),
    demandKva: r.billable_demand_kva, fixedRate: r.fixed_rate_per_kva,
    fppaPct: r.fppa_pct, edPct: r.ed_pct, rebatePct: r.rebate_pct,
    charges: {
      energyRs: c.energyRs, fixedRs: c.fixedRs, minimumRs: c.minimumRs, excessDemandRs: c.excessDemandRs, lowPfRs: c.lowPfRs,
      fppaRs: c.fppaRs, edRs: c.edRs, totalRs: c.totalRs, rebateRs: c.rebateRs,
    },
    iex: s ? { kwh: s.iex.settledKwh, rs: s.iex.totalRs } : null,
    solar: s ? { kwh: s.solar.settledKwh, rs: s.solar.costRs } : null,
    allGridRs: s ? s.allGrid.totalRs : null,
    savingsRs: s ? s.savingsRs : null,
    noUpsldc: d.noUpsldc,
    incomplete: r.energy_rs == null,
  };
}

/** What the DISCOM bill, IEX and solar cost together; null while the month's open access isn't priced. */
export const spendOf = (b: AnnualBill): number | null =>
  b.kind === 'other' ? b.charges.totalRs : b.iex && b.solar ? b.charges.totalRs + b.iex.rs + b.solar.rs : null;

/**
 * A month of the year with no read bill. Its bill comes out the month after: `due` while that is this month or
 * next month, `future` before the month has even begun, `missing` once its bill should have been read.
 */
export type NoBill = 'future' | 'due' | 'missing';

export type AnnualMonth = { month: string; bill: AnnualBill } | { month: string; bill: null; state: NoBill; dueIn: string };

export interface AnnualSummary {
  fy: Fy;
  months: AnnualMonth[];
  bills: AnnualBill[];
  /** read months, first and last (of the bills in the totals) */
  span: { from: string; to: string } | null;
  /** runs of months with no bill, by state, for the status line */
  notBilled: { from: string; to: string } | null;
  missing: string[];
  needsReview: string[];
  /** read bills left out of the totals: their energy charge wasn't read */
  incomplete: string[];
  /** bills in the totals with a ToD table, so a consumption figure */
  consumptionBills: number;
  /** OA adjustment bills whose IEX and solar couldn't be priced (no UPSLDC account) */
  unpriced: string[];
  consumptionKvah: number;
  gridKvah: number;
  /** share of consumption met by open access, over bills with both figures */
  oaShare: number | null;
  charges: Charges;
  fppa: { min: number; max: number } | null;
  /** the same rate on every bill, else null */
  edPct: number | null; rebatePct: number | null;
  /** fixed charges as demand × rate × bills, when every bill has the same demand and rate */
  fixedBasis: { kva: number; rate: number; bills: number } | null;
  iex: { kwh: number; rs: number };
  solar: { kwh: number; rs: number };
  /** DISCOM bills + IEX + solar */
  spendRs: number;
  /** ₹ / kVAh over the months whose spend is complete */
  avgCost: number | null;
  /** savings, over the bills that have them */
  savings: { bills: number; allGridRs: number; savingsRs: number; pct: number | null; allGridPerKvah: number | null } | null;
}

/** The year: each of its 12 months, and the totals of the read bills among them. `today` is IST 'YYYY-MM-DD'. */
export function summariseYear(fy: Fy, bills: AnnualBill[], today: string): AnnualSummary {
  const current = today.slice(0, 7);
  const byMonth = new Map(bills.map((b) => [b.month, b]));
  const months: AnnualMonth[] = fyMonths(fy).map((m) => {
    const bill = byMonth.get(m);
    if (bill) return { month: m, bill };
    const dueIn = addMonths(m, 1);
    const state: NoBill = m > current ? 'future' : dueIn >= current ? 'due' : 'missing';
    return { month: m, bill: null, state, dueIn };
  });
  // the bills in the totals: those whose energy charge was read
  const read = months.flatMap((x) => (x.bill && !x.bill.incomplete ? [x.bill] : []));
  const notYet = months.filter((x) => !x.bill && x.state !== 'missing').map((x) => x.month);

  const charges: Charges = { energyRs: 0, fixedRs: 0, minimumRs: 0, excessDemandRs: 0, lowPfRs: 0, fppaRs: 0, edRs: 0, totalRs: 0, rebateRs: 0 };
  for (const b of read) for (const k of Object.keys(charges) as (keyof Charges)[]) charges[k] += b.charges[k];

  let consumptionKvah = 0, gridKvah = 0, shareCons = 0, shareGrid = 0;
  const iex = { kwh: 0, rs: 0 }, solar = { kwh: 0, rs: 0 };
  let completeSpend = 0, completeKvah = 0, allGridRs = 0, savingsRs = 0, savedBills = 0, savedKvah = 0;
  for (const b of read) {
    consumptionKvah += b.consumptionKvah ?? 0;
    gridKvah += b.gridKvah ?? 0;
    if (b.consumptionKvah != null && b.gridKvah != null) { shareCons += b.consumptionKvah; shareGrid += b.gridKvah; }
    if (b.iex) { iex.kwh += b.iex.kwh; iex.rs += b.iex.rs; }
    if (b.solar) { solar.kwh += b.solar.kwh; solar.rs += b.solar.rs; }
    const spend = spendOf(b);
    if (spend != null && b.consumptionKvah) { completeSpend += spend; completeKvah += b.consumptionKvah; }
    if (b.savingsRs != null && b.allGridRs != null) {
      savedBills++; allGridRs += b.allGridRs; savingsRs += b.savingsRs; savedKvah += b.consumptionKvah ?? 0;
    }
  }

  const fppas = read.map((b) => b.fppaPct).filter((x): x is number => x != null);
  const same = (xs: (number | null)[]) => (xs.length && xs.every((x) => x != null && x === xs[0]) ? xs[0]! : null);
  const kva = same(read.map((b) => b.demandKva)), rate = same(read.map((b) => b.fixedRate));
  const fixedBasis = kva != null && rate != null && Math.abs(kva * rate * read.length - charges.fixedRs) < 1
    ? { kva, rate, bills: read.length } : null;

  return {
    fy, months, bills: read,
    span: read.length ? { from: read[0]!.month, to: read[read.length - 1]!.month } : null,
    notBilled: notYet.length ? { from: notYet[0]!, to: notYet[notYet.length - 1]! } : null,
    missing: months.filter((x) => !x.bill && x.state === 'missing').map((x) => x.month),
    needsReview: read.filter((b) => b.status === 'needs_review').map((b) => b.month),
    incomplete: months.flatMap((x) => (x.bill?.incomplete ? [x.month] : [])),
    consumptionBills: read.filter((b) => b.consumptionKvah != null).length,
    unpriced: read.filter((b) => b.kind === 'oa_adjustment' && spendOf(b) == null).map((b) => b.month),
    consumptionKvah, gridKvah,
    oaShare: shareCons > 0 ? 1 - shareGrid / shareCons : null,
    charges,
    fppa: fppas.length ? { min: Math.min(...fppas), max: Math.max(...fppas) } : null,
    edPct: same(read.map((b) => b.edPct)), rebatePct: same(read.map((b) => b.rebatePct)),
    fixedBasis,
    iex, solar,
    spendRs: charges.totalRs + iex.rs + solar.rs,
    avgCost: completeKvah > 0 ? completeSpend / completeKvah : null,
    savings: savedBills ? {
      bills: savedBills, allGridRs, savingsRs,
      pct: allGridRs > 0 ? savingsRs / allGridRs : null,
      allGridPerKvah: savedKvah > 0 ? allGridRs / savedKvah : null,
    } : null,
  };
}

/** Financial years that hold at least one of `months` (read consumption months), newest first. */
export function yearsOf(months: string[]): Fy[] {
  return [...new Set(months.map(fyOf))].sort().reverse();
}

/** y-axis ticks for ₹ values: a step of 1, 2, 2.5 or 5 × 10ⁿ, at most 5 gaps, lowest tick below the smallest value. */
export function rupeeTicks(values: number[]): number[] {
  const v = values.filter((x) => Number.isFinite(x) && x > 0);
  if (!v.length) return [0, 1e5];
  const lo = Math.min(...v), hi = Math.max(...v);
  const span = Math.max(hi - lo, hi * 0.2);
  const raw = span / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * pow).find((s) => s >= raw)!;
  const from = Math.max(0, Math.floor((lo - span * 0.1) / step) * step);
  const to = Math.ceil((hi + span * 0.05) / step) * step;
  const out: number[] = [];
  for (let x = from; x <= to + step / 2; x += step) out.push(Math.round(x * 100) / 100);
  return out;
}

/** ₹ axis label: "₹60 L", "₹1.2 Cr", "₹50k" */
export function rupeeTick(v: number): string {
  const trim = (s: string) => s.replace(/\.0+$/, '');
  // two decimals, a trailing zero dropped but one kept: 1.0, 1.2, 1.25
  if (v >= 1e7) return `₹${(v / 1e7).toFixed(2).replace(/(\.\d)0$/, '$1')} Cr`;
  if (v >= 1e5) return `₹${trim((v / 1e5).toFixed(1))} L`;
  if (v >= 1e3) return `₹${trim((v / 1e3).toFixed(1))}k`;
  return `₹${Math.round(v)}`;
}
