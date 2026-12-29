// The Overview's OA timeline, computed from one series: the current month's metered demand by day, and each month's OA
// side (its windows, OA rows and block names). The slider then works out every step here, in the browser, so moving it
// is instant rather than a request per step. Pure, so the node:test suite can load it.
//
// A step's figures are the same as loadOaBuckets' for that day or month (the server's figures for today).

import { BUCKET_SUM_KEYS, capFromBlocks, oaBuckets, type BucketRowIn, type BucketWindowIn } from './oa-buckets.ts';
import { bankInFor, bankingOf, bankOutOf, meterCovers, windowBlocks, type BankState } from './oa-banking.ts';
import { projectedDemand } from './oa-timeline.ts';
import type { OaBucketsData } from './queries/settlement.ts';

/** One consumption month's OA side: the windows it's drawn in, the OA rows, and each block's ToD name (names[b-1]). */
export interface OaSeriesMonth {
  consumptionMonth: string;
  oaMonth: string;
  windowsFrom: OaBucketsData['windowsFrom'];
  source: 'meter' | 'forecast';
  windows: BucketWindowIn[];
  rows: BucketRowIn[];
  names: (string | null)[];
  /** solar banked in from the month before (oa-banking.ts); null when nothing is. Next month's comes from this
   *  month's projected surplus, worked out per step (oaSeriesStep). */
  bank?: BankState | null;
  /** each window's consumption in the OA month ([tod, kWh]), the cap on its OA; null when not known. Next month's (its
   *  OA month is this one, still running) is this month's projected consumption, worked out per step. */
  cap?: [number, number][] | null;
}

export interface OaSeries {
  /** today, 'YYYY-MM-DD' (IST), and its index in the current month (0-based) */
  today: string;
  todayIdx: number;
  /** the current month runs past today */
  partial: boolean;
  /** metered demand of the current month, for the days with meter data up to today: their dates in order, and per
   *  date the kWh of each block (96) */
  meterDates: string[];
  meterDaily: number[][];
  thisMonth: OaSeriesMonth;
  nextMonth: OaSeriesMonth | null;
  /** days in next month (its demand is projected over them) */
  nextDays: number;
  /** a plant whose meter reads wrong (lib/meter-faults.ts): the finished month's end from its read DISCOM bill, in kWh
   *  (kVAh × PF), standing in for the meter at the month's last day */
  billEnd?: OaBucketsData | null;
}

const BLOCKS = 96;

/** The demand of the blocks summed over the metered days up to and including `upTo` (a date). */
function meteredUpTo(s: OaSeries, upTo: string): number[] {
  const out = new Array<number>(BLOCKS).fill(0);
  s.meterDates.forEach((d, i) => {
    if (d > upTo) return;
    for (let b = 0; b < BLOCKS; b++) out[b]! += s.meterDaily[i]![b] ?? 0;
  });
  return out;
}

/**
 * The figures for one timeline step, keyed as the slider keys them: 'day=YYYY-MM-DD' (a day of the current month: the
 * month to date as it stood on that day, metered up to today and projected after it) or 'month=YYYY-MM' (next month,
 * projected from the current month's daily average). Null when the step has no OA rows yet.
 */
export function oaSeriesStep(s: OaSeries, key: string): OaBucketsData | null {
  // the metered days' average per block, which the projection is taken from (none without meter data)
  const basis = s.meterDates.length
    ? { demandByBlock: meteredUpTo(s, s.today), withData: s.meterDates.length }
    : null;

  if (key.startsWith('start=')) {
    const m = s.thisMonth;
    if (key.slice(6) !== m.consumptionMonth) return null;
    return build(m, new Array<number>(BLOCKS).fill(0), {
      days: { withData: 0, to: null, partial: s.partial },
      projected: null,
    });
  }

  if (key.startsWith('day=')) {
    const day = key.slice(4);
    const m = s.thisMonth;
    if (s.billEnd && day === monthEndOf(m.consumptionMonth)) return s.billEnd;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day.slice(0, 7) !== m.consumptionMonth) return null;
    const i = Number(day.slice(8, 10)) - 1;
    if (m.consumptionMonth > s.today.slice(0, 7)) {
      const ahead = i + 1;
      const demandByBlock = projectedDemand(new Array<number>(BLOCKS).fill(0), basis, ahead);
      return build(m, demandByBlock, {
        days: { withData: 0, to: null, partial: true },
        projected: basis && ahead > 0 ? { days: ahead, basisDays: basis.withData } : null,
        day,
      });
    }
    const withData = s.meterDates.filter((d) => d <= day);
    const ahead = Math.max(0, i - s.todayIdx);
    const demandByBlock = projectedDemand(meteredUpTo(s, day), basis, ahead);
    return build(m, demandByBlock, {
      days: { withData: withData.length, to: withData[withData.length - 1] ?? null, partial: s.partial },
      projected: ahead > 0 && basis ? { days: ahead, basisDays: basis.withData } : null,
      day,
    }, { withData: withData.length, days: Math.min(i, s.todayIdx) + 1 });
  }

  if (key.startsWith('month=')) {
    const next = s.nextMonth;
    if (!next || key.slice(6) !== next.consumptionMonth) return null;
    // what this month banks into next: its solar left at the month's end, as projected now
    const end = oaSeriesStep(s, `day=${monthEndOf(s.thisMonth.consumptionMonth)}`);
    const banked: OaSeriesMonth = end && hasSolar(s.thisMonth)
      ? { ...next, bank: { month: next.consumptionMonth, fromMonth: s.thisMonth.consumptionMonth, known: true, reason: null, provisional: true, parcels: bankOutOf(end.buckets) } }
      : next;
    // the cap: this month's consumption per window, projected to its end (when its meter covers the days so far)
    const lastIdx = Number(monthEndOf(s.thisMonth.consumptionMonth).slice(8, 10)) - 1;
    const thisEnd = projectedDemand(meteredUpTo(s, s.today), basis, Math.max(0, lastIdx - s.todayIdx));
    const covered = basis && s.todayIdx >= 0 && meterCovers(basis.withData, s.todayIdx);
    const m: OaSeriesMonth = { ...banked, cap: covered ? [...capFromBlocks(thisEnd, next.windows)] : null };
    const demandByBlock = projectedDemand(new Array<number>(BLOCKS).fill(0), basis, s.nextDays);
    return build(m, demandByBlock, {
      days: { withData: 0, to: null, partial: true },
      projected: basis && s.nextDays > 0 ? { days: s.nextDays, basisDays: basis.withData } : null,
    });
  }
  return null;
}

/** A read bill's month (kVAh) in kWh: every energy figure × the bill's PF, so it adds up with meter months. */
export function billInKwh(d: OaBucketsData, pf: number): OaBucketsData {
  const scale = <T extends object>(o: T): T => {
    const out = { ...o } as Record<string, unknown>;
    for (const k of BUCKET_SUM_KEYS) if (typeof out[k] === 'number') out[k] = (out[k] as number) * pf;
    return out as T;
  };
  const b = d.banking;
  return {
    ...d, total: scale(d.total),
    // the bill covers the whole month
    buckets: d.buckets.map((x) => ({ ...scale(x), capKwh: x.capKwh == null ? null : x.capKwh * pf })),
    days: { ...d.days, withData: Number(monthEndOf(d.consumptionMonth).slice(8, 10)), to: monthEndOf(d.consumptionMonth) },
    banking: b ? { ...b, surplusInKwh: b.surplusInKwh * pf, inKwh: b.inKwh * pf, usedKwh: b.usedKwh * pf, lapsedKwh: b.lapsedKwh * pf,
      surplusOutKwh: b.surplusOutKwh * pf, outKwh: b.outKwh * pf } : b,
  };
}

/** The month's OA has solar (B) in it, or solar banked in: only then is there banking to show. */
const hasSolar = (m: OaSeriesMonth) => m.rows.some((r) => (r.intra_state_share_mwh ?? 0) > 0) || !!m.bank?.parcels.length;
const monthEndOf = (ym: string) => {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

function build(m: OaSeriesMonth, demandByBlock: number[], extra: Pick<OaBucketsData, 'days' | 'projected'> & { day?: string },
  /** the metered days up to the step, and the days it covers so far (today at most): a short meter banks nothing */
  cover?: { withData: number; days: number }): OaBucketsData | null {
  if (!m.rows.length) return null;
  const bankIn = m.bank?.known ? bankInFor(m.bank.parcels, windowBlocks(m.windows)) : undefined;
  const { buckets, total } = oaBuckets({
    windows: m.windows, rows: m.rows, demandByBlock, nameOfBlock: (b) => m.names[b - 1] ?? null, bankIn,
    cap: m.cap ? new Map(m.cap) : undefined,
  });
  return {
    oaMonth: m.oaMonth, consumptionMonth: m.consumptionMonth, windowsFrom: m.windowsFrom, source: m.source, bill: null,
    buckets, total, banking: hasSolar(m) || m.bank?.known === false ? bankingOf(m.bank, total, !cover || meterCovers(cover.withData, cover.days)) : null,
    ...extra,
  };
}
