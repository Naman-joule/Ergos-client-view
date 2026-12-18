// The Overview's OA timeline, computed from one series: the current month's metered demand by day, and each month's OA
// side (its windows, OA rows and block names). The slider then works out every step here, in the browser, so moving it
// is instant rather than a request per step. Pure, so the node:test suite can load it.
//
// A step's figures are the same as loadOaBuckets' for that day or month (the server's figures for today).

import { oaBuckets, type BucketRowIn, type BucketWindowIn } from './oa-buckets.ts';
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
    });
  }

  if (key.startsWith('month=')) {
    const m = s.nextMonth;
    if (!m || key.slice(6) !== m.consumptionMonth) return null;
    const demandByBlock = projectedDemand(new Array<number>(BLOCKS).fill(0), basis, s.nextDays);
    return build(m, demandByBlock, {
      days: { withData: 0, to: null, partial: true },
      projected: basis && s.nextDays > 0 ? { days: s.nextDays, basisDays: basis.withData } : null,
    });
  }
  return null;
}

function build(m: OaSeriesMonth, demandByBlock: number[], extra: Pick<OaBucketsData, 'days' | 'projected'> & { day?: string }): OaBucketsData | null {
  if (!m.rows.length) return null;
  const { buckets, total } = oaBuckets({
    windows: m.windows, rows: m.rows, demandByBlock, nameOfBlock: (b) => m.names[b - 1] ?? null,
  });
  return {
    oaMonth: m.oaMonth, consumptionMonth: m.consumptionMonth, windowsFrom: m.windowsFrom, source: m.source, bill: null,
    buckets, total, ...extra,
  };
}
