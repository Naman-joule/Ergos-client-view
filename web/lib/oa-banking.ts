// Solar banking. Pure, so the node:test suite can load it.
//
// The OA month's solar is used in the consumption month (OA M → consumption M+1). Solar the consumption month leaves
// unused in a ToD window is banked: the next consumption month gets it in the same window, less an 8% banking loss
// (100 units, 80 used, 20 surplus → 18.4 next month). There it is used after IEX and before that month's own solar;
// what it doesn't use lapses (it is never banked again). Only solar is banked: unused IEX lapses as before.
//
// Banked solar is used before fresh solar, so it changes how much fresh solar is left, and so what is banked next:
// the months form a chain, walked from the plant's first OA month (bankChain).

import { slotBlocks, type BillTodIn } from './bill-savings.ts';
import { projectedDemand } from './oa-timeline.ts';
import { BANKING_LOSS, billBuckets, capFromBlocks, oaBuckets, type BucketRowIn, type BucketWindowIn, type OaBucket, type OaBucketTotal } from './oa-buckets.ts';

const EPS = 0.5;   // kWh: below this is rounding

/** Surplus solar banked out of one window: its blocks of the day and the kWh after the banking loss. */
export interface BankParcel { blocks: number[]; kwh: number }

/** What a consumption month gets banked in from the month before. */
export interface BankState {
  /** the consumption month the solar is banked into, and the one whose surplus it is ('YYYY-MM') */
  month: string; fromMonth: string;
  /** false when the month before's consumption isn't known (its meter is short and no bill is read): its surplus
   *  can't be told from missing meter data, so nothing is banked */
  known: boolean;
  reason: 'meter-short' | null;
  /** the month before is still running: its surplus so far, projected to its end */
  provisional: boolean;
  /** per window of the month before, kWh after the banking loss */
  parcels: BankParcel[];
}

/** A window's blocks of the day, by its ToD number. */
export const windowBlocks = (windows: { tod: number; hours: string | null }[]) =>
  windows.map((w) => ({ tod: w.tod, blocks: slotBlocks(w.hours) })).filter((w) => w.blocks.length);

/** The surplus solar a month's buckets bank out, per window (× `toKwh` from the buckets' unit: a bill's PF). */
export function bankOutOf(buckets: OaBucket[], toKwh = 1): BankParcel[] {
  return buckets.filter((b) => b.tod !== 0 && b.blocks.length && b.solarLeftKwh > EPS)
    .map((b) => ({ blocks: b.blocks, kwh: b.solarLeftKwh * toKwh * (1 - BANKING_LOSS) }));
}

/**
 * The banked solar each of a month's windows gets (tod → its unit: × `unit`, a bill's 1 ÷ PF). The same window takes
 * it; when the windows change with the season, a parcel is shared out by how many of its blocks each window holds.
 */
export function bankInFor(parcels: BankParcel[], windows: { tod: number; blocks: number[] }[], unit = 1): Map<number, number> {
  const out = new Map<number, number>();
  for (const p of parcels) {
    if (!p.blocks.length || p.kwh <= 0) continue;
    for (const w of windows) {
      const own = new Set(w.blocks);
      const overlap = p.blocks.filter((b) => own.has(b)).length;
      if (overlap) out.set(w.tod, (out.get(w.tod) ?? 0) + (p.kwh * overlap / p.blocks.length) * unit);
    }
  }
  return out;
}

/** One consumption month of the chain, as its Overview settles it at the month's end. */
export interface ChainMonthIn {
  month: string;
  windows: BucketWindowIn[];
  rows: BucketRowIn[];
  /** the month's consumption per block (kWh), projected to its end while it runs */
  demandByBlock: number[];
  /** the consumption is known for the whole month: a read bill, or meter data on most of its days */
  complete: boolean;
  /** the month is still running (its demand is projected) */
  provisional?: boolean;
  /** the month's read OA adjustment bill (kVAh): settled from it rather than the meter (its prev_kvah is the cap) */
  bill?: { tod: (BillTodIn & { prev_kvah?: number | null })[]; lineLossPct: number | null; pf: number | null } | null;
  /** each window's consumption in the OA month (tod → kWh): the cap on its OA (oaMonthCap); none known, no cap */
  cap?: Map<number, number> | null;
}

const nextMonth = (ym: string) => {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
};

/** One month's buckets with the solar banked into it (none when that isn't known). */
export function chainBuckets(m: ChainMonthIn, bank: BankState | null | undefined): { buckets: OaBucket[]; total: OaBucketTotal } {
  const known = bank?.known ? bank : null;
  if (m.bill) {
    const pf = m.bill.pf && m.bill.pf > 0 ? m.bill.pf : 1;
    const bankIn = known ? bankInFor(known.parcels, windowBlocks(m.bill.tod), 1 / pf) : undefined;
    return billBuckets({ tod: m.bill.tod, rows: m.rows, lineLossPct: m.bill.lineLossPct, pf: m.bill.pf, bankIn });
  }
  const bankIn = known ? bankInFor(known.parcels, windowBlocks(m.windows)) : undefined;
  return oaBuckets({ windows: m.windows, rows: m.rows, demandByBlock: m.demandByBlock, bankIn, cap: m.cap });
}

const daysOf = (ym: string) => {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
};

type CapBill = { tod: { hours: string | null; consumption_kvah: number | null }[]; pf: number | null };

/**
 * The bill the cap is read from (oaMonthCap). First the next month's bill (the consumption month's): its "previous
 * month" column (prev_kvah) is the OA month's use per window as the DISCOM restates it and caps against, which can
 * differ from what the OA month's own bill printed (C1's October 2026 bill: 23 MVAh in 11–17; November's: 531). Taken
 * when every window has it, at the OA month's PF (else the next bill's). Else the OA month's own bill.
 */
export function capBillOf(next: { tod: { hours: string | null; prev_kvah?: number | null }[]; pf: number | null } | null,
  own: CapBill | null): CapBill | null {
  if (next && next.tod.length && next.tod.every((t) => typeof t.prev_kvah === 'number')) {
    return { tod: next.tod.map((t) => ({ hours: t.hours, consumption_kvah: t.prev_kvah as number })), pf: own?.pf ?? next.pf };
  }
  return own;
}

/**
 * The cap on each window's OA: the window's consumption in the OA month (tod → kWh), as the DISCOM takes it. From the
 * consumption month's bill restating it (capBillOf), else the OA month's read bill when its windows are the same (kVAh × its PF), else its meter when that covers the month (the
 * running month projected to its end at its daily average). Undefined when neither is known (a short or faulty meter,
 * no bill): then no cap.
 */
export function oaMonthCap(windows: { tod: number; hours: string | null }[], oaMonth: string, today: string,
  bill: { tod: { hours: string | null; consumption_kvah: number | null }[]; pf: number | null } | null,
  meter: { demandByBlock: number[]; withData: number } | null, faulty = false): Map<number, number> | undefined {
  if (bill) {
    const byBlocks = new Map(bill.tod.map((t) => [slotBlocks(t.hours).join(','), t]));
    const hit = windows.map((w) => byBlocks.get(slotBlocks(w.hours).join(',')));
    const pf = bill.pf && bill.pf > 0 ? bill.pf : 1;
    if (hit.every((t) => t && typeof t.consumption_kvah === 'number')) {
      return new Map(windows.map((w, i) => [w.tod, hit[i]!.consumption_kvah! * pf]));
    }
  }
  if (!meter || faulty || meter.withData <= 0) return undefined;
  const current = today.slice(0, 7);
  if (oaMonth > current) return undefined;
  const days = daysOf(oaMonth);
  if (oaMonth === current) {
    const todayDay = Number(today.slice(8, 10));
    if (!meterCovers(meter.withData, todayDay - 1)) return undefined;
    return capFromBlocks(projectedDemand(meter.demandByBlock, meter, days - todayDay), windows);
  }
  return meterCovers(meter.withData, days) ? capFromBlocks(meter.demandByBlock, windows) : undefined;
}

/**
 * The chain: each month settled with what the month before banked into it, then its own surplus solar banked into
 * the next. Returns, per consumption month, what it gets banked in (keyed by that month, so the month after the last
 * one given is there too). The first month gets nothing.
 */
export function bankChain(months: ChainMonthIn[]): Map<string, BankState> {
  const out = new Map<string, BankState>();
  for (const m of [...months].sort((a, b) => a.month.localeCompare(b.month))) {
    const { buckets } = chainBuckets(m, out.get(m.month));
    const to = nextMonth(m.month);
    const toKwh = m.bill?.pf && m.bill.pf > 0 ? m.bill.pf : 1;
    out.set(to, m.complete
      ? { month: to, fromMonth: m.month, known: true, reason: null, provisional: !!m.provisional, parcels: bankOutOf(buckets, m.bill ? toKwh : 1) }
      : { month: to, fromMonth: m.month, known: false, reason: 'meter-short', provisional: !!m.provisional, parcels: [] });
  }
  return out;
}

/** A month's banking at a glance, in its buckets' unit: banked in (and the surplus it came from), used, lapsed, and
 *  what it banks out to the next month. */
export interface OaBanking {
  fromMonth: string | null;
  known: boolean;
  reason: BankState['reason'];
  /** the month before was still running: what it banks in is projected */
  inProvisional: boolean;
  surplusInKwh: number; inKwh: number; usedKwh: number; lapsedKwh: number;
  /** this month's solar left, and what it banks into the next month */
  surplusOutKwh: number; outKwh: number;
  /** false when this month's own meter is short: its surplus can't be told from missing meter data, so it banks nothing */
  outKnown: boolean;
  /** a group's banking: how many of its plants' banking in (or out) isn't known; the figures are the rest's */
  unknownIn?: number; unknownOut?: number;
}

/** The share of a month's days its meter must cover for its surplus solar to count (bank). */
export const METER_COVER = 0.9;
/** A month's consumption is known well enough to bank its surplus: meter data on most of the days it covers so far. */
export const meterCovers = (withData: number, daysSoFar: number) => daysSoFar <= 0 || withData >= METER_COVER * daysSoFar;

export function bankingOf(bank: BankState | null | undefined, total: OaBucketTotal, outKnown = true): OaBanking {
  return {
    fromMonth: bank?.fromMonth ?? null,
    known: bank ? bank.known : true,
    reason: bank?.reason ?? null,
    inProvisional: !!bank?.provisional,
    surplusInKwh: total.bankKwh / (1 - BANKING_LOSS), inKwh: total.bankKwh, usedKwh: total.bankUsedKwh, lapsedKwh: total.bankLeftKwh,
    surplusOutKwh: total.solarLeftKwh, outKwh: outKnown ? total.bankOutKwh : 0, outKnown,
  };
}
