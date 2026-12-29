// The group Overview: every plant of a client at once. Pure, so the node:test suite can load it.
//
// Each plant is settled on its own, exactly as its own Overview settles it (oaBuckets: IEX first, then solar, per
// DISCOM ToD window, against the window's metered consumption). The group's bucket for a window is then the sum of the
// plants' buckets for that window: stored, used, left and grid each added up. One plant's unused OA never covers
// another plant's grid draw, so the group always equals the sum of the plant Overviews.
//
// The figures come from each plant's timeline series (oa-series.ts), so the server's month-end figures and every step
// of the day slider are worked out the same way, from the plant meters.

import { BUCKET_SUM_KEYS, type OaBucket, type OaBucketTotal } from './oa-buckets.ts';
import { oaSeriesStep, type OaSeries } from './oa-series.ts';
import type { OaBucketsData } from './queries/settlement.ts';

export interface GroupBucketsData extends OaBucketsData {
  /** the plants' windows aren't all the same: each window is kept apart under its own label */
  mixedWindows: boolean;
  /** how many plants have buckets in the sum */
  plants: number;
  /** the plants added up by window set (one set unless mixedWindows), the most plants first */
  sets: GroupWindowSet[];
}

/** Plants on the same ToD windows, added up. */
export interface GroupWindowSet {
  /** the set's windows: their labels, sorted and joined */
  key: string;
  /** the plants in the set: their places in the list summed (the group's plant order) */
  plants: number[];
  buckets: OaBucket[]; total: OaBucketTotal;
  /** each window's plants (by label): what lapsed over the OA month's use, and the solar left, per plant */
  byPlant: Record<string, GroupPlantShare[]>;
}

/** One plant's part of a group window: OA over the OA month's use (lapsed) and solar left. */
export interface GroupPlantShare { plant: number; overCapKwh: number; solarLeftKwh: number }

const SUM_KEYS = BUCKET_SUM_KEYS;

const zeroTotal = (): OaBucketTotal => ({
  iexKwh: 0, solarKwh: 0, deliveredKwh: 0, demandKwh: 0, carriedKwh: 0, bankKwh: 0, iexUsedKwh: 0, bankUsedKwh: 0, solarUsedKwh: 0,
  usedKwh: 0, iexLeftKwh: 0, bankLeftKwh: 0, solarLeftKwh: 0, leftKwh: 0, bankOutKwh: 0, gridKwh: 0, usedShare: null,
  overCapKwh: 0, movedOutKwh: 0, movedOutIexKwh: 0, movedInKwh: 0, movedInIexKwh: 0, movedInSolarKwh: 0,
});
/** The share of the OA stored that went to consumption: in its own window, or credited to another (moved out). */
const ownShare = (b: OaBucketTotal) => (b.deliveredKwh > 0
  ? (b.iexUsedKwh + b.bankUsedKwh + b.solarUsedKwh + b.movedOutKwh) / b.deliveredKwh : null);

/** Where a window starts in the DISCOM's day (from 05:00), so the windows keep the bill's order. */
const dayOrder = (b: OaBucket) => (b.tod === 0 || !b.blocks.length ? 999 : ((b.blocks[0]! - 21 + 96) % 96));

/** A plant's window set: its windows' labels, sorted ("Other" left out). Plants with the same set are added up together. */
const windowSet = (p: OaBucketsData) => p.buckets.filter((b) => b.tod !== 0).map((b) => b.label).sort().join('|');

/** Buckets added up per window, keyed by the window's label ("05:00–11:00"), in the day's order, with their total. */
function addUp(have: OaBucketsData[]): { buckets: OaBucket[]; total: OaBucketTotal } {
  const byLabel = new Map<string, OaBucket>();
  for (const p of have) {
    // a plant whose own meter is short banks nothing out: its surplus isn't known (as its row shows)
    const outUnknown = p.banking?.outKnown === false;
    for (const b0 of p.buckets) {
      const b = outUnknown ? { ...b0, bankOutKwh: 0 } : b0;
      const key = b.tod === 0 ? 'Other' : b.label;
      const s = byLabel.get(key);
      if (!s) {
        // the cap is each plant's own: the group's window has none of its own
        byLabel.set(key, { ...b, blocks: [...b.blocks], periods: [...b.periods], capKwh: null });
        continue;
      }
      for (const k of SUM_KEYS) s[k] += b[k];
      for (const per of b.periods) if (!s.periods.includes(per)) s.periods.push(per);
      s.name ??= b.name;
    }
  }
  const buckets = [...byLabel.values()].sort((a, b) => dayOrder(a) - dayOrder(b));
  let n = 0;
  for (const b of buckets) {
    b.tod = b.tod === 0 ? 0 : ++n;
    b.usedShare = ownShare(b);
  }
  const total = zeroTotal();
  for (const b of buckets) for (const k of SUM_KEYS) total[k] += b[k];
  total.usedShare = ownShare(total);
  return { buckets, total };
}

/** Each window's plants (by the window's label, "Other" for periods in no window): lapsed and solar left per plant. */
function sharesOf(parts: (OaBucketsData | null | undefined)[], members: number[]): Record<string, GroupPlantShare[]> {
  const out: Record<string, GroupPlantShare[]> = {};
  for (const i of members) {
    for (const b of parts[i]!.buckets) {
      const key = b.tod === 0 ? 'Other' : b.label;
      (out[key] ??= []).push({ plant: i, overCapKwh: b.overCapKwh, solarLeftKwh: b.solarLeftKwh });
    }
  }
  return out;
}

/**
 * The plants' buckets added up per window, keyed by the window's label ("05:00–11:00"). Plants without figures (null)
 * are left out. Null when no plant has any. Plants on different ToD windows are also added up apart, one set per
 * window set (`sets`, the most plants first), so each set can be drawn on its own windows; `buckets` has every window.
 */
export function sumBuckets(parts: (OaBucketsData | null | undefined)[]): GroupBucketsData | null {
  const idx = parts.map((p, i) => (p && p.buckets.length > 0 ? i : -1)).filter((i) => i >= 0);
  const have = idx.map((i) => parts[i]!);
  if (!have.length) return null;
  const { buckets, total } = addUp(have);
  const bySet = new Map<string, number[]>();
  idx.forEach((i, j) => { const k = windowSet(have[j]!); bySet.set(k, [...(bySet.get(k) ?? []), i]); });
  const sets: GroupWindowSet[] = [...bySet.values()]
    .map((members) => ({ key: windowSet(parts[members[0]!]!), plants: members, ...addUp(members.map((i) => parts[i]!)), byPlant: sharesOf(parts, members) }))
    .sort((a, b) => b.plants.length - a.plants.length || dayOrder(a.buckets[0]!) - dayOrder(b.buckets[0]!));
  const mixedWindows = sets.length > 1;

  const first = have[0]!;
  const withData = Math.max(...have.map((p) => p.days.withData));
  const to = have.map((p) => p.days.to).filter((d): d is string => !!d).sort().pop() ?? null;
  const projected = have.map((p) => p.projected).filter((x): x is NonNullable<typeof x> => !!x)
    .sort((a, b) => b.days - a.days)[0] ?? null;
  // banking: each plant banks only into itself, so the group's is the plants' added up
  const banks = have.map((p) => p.banking).filter((x): x is NonNullable<typeof x> => !!x);
  const banking = banks.length ? {
    fromMonth: banks.find((x) => x.fromMonth)?.fromMonth ?? null,
    known: banks.some((x) => x.known), reason: banks.find((x) => !x.known)?.reason ?? null,
    unknownIn: banks.filter((x) => !x.known).length, unknownOut: banks.filter((x) => !x.outKnown).length,
    inProvisional: banks.some((x) => x.inProvisional),
    surplusInKwh: banks.reduce((a, x) => a + x.surplusInKwh, 0), inKwh: banks.reduce((a, x) => a + x.inKwh, 0),
    usedKwh: banks.reduce((a, x) => a + x.usedKwh, 0), lapsedKwh: banks.reduce((a, x) => a + x.lapsedKwh, 0),
    surplusOutKwh: banks.filter((x) => x.outKnown).reduce((a, x) => a + x.surplusOutKwh, 0), outKwh: banks.reduce((a, x) => a + x.outKwh, 0),
    outKnown: banks.some((x) => x.outKnown),
  } : null;
  return {
    banking,
    oaMonth: first.oaMonth, consumptionMonth: first.consumptionMonth, windowsFrom: first.windowsFrom,
    source: have.some((p) => p.source === 'forecast') ? 'forecast' : 'meter', bill: null,
    buckets, total,
    days: { withData, to, partial: have.some((p) => p.days.partial) },
    projected,
    ...(first.day ? { day: first.day } : {}),
    mixedWindows, plants: have.length, sets,
  };
}

/** One slider step for the group: each plant's step (oaSeriesStep), then added up. */
export function groupStep(series: (OaSeries | null | undefined)[], key: string): GroupBucketsData | null {
  return sumBuckets(series.map((s) => (s ? oaSeriesStep(s, key) : null)));
}

/** The metered kWh in a series up to and including `upTo` (all its days when upTo is null). */
export function meteredKwh(s: OaSeries, upTo: string | null): number {
  let kwh = 0;
  s.meterDates.forEach((d, i) => {
    if (upTo && d > upTo) return;
    for (const v of s.meterDaily[i] ?? []) kwh += v || 0;
  });
  return kwh;
}

export interface GroupPlantIn { id: number; name: string; series: OaSeries | null }

export interface GroupPlantRow {
  id: number; name: string;
  /** consumption: the plant's buckets', or its meter alone when it has no OA figures */
  demandKwh: number; iexUsedKwh: number; solarUsedKwh: number; gridKwh: number; iexLeftKwh: number; solarLeftKwh: number;
  /** solar banked in from the month before: in, used and lapsed; and this month's surplus banked out to the next */
  bankKwh: number; bankUsedKwh: number; bankLeftKwh: number; bankOutKwh: number;
  /** OA stored (delivered), OA over the OA month's consumption that lapsed, and surplus credited between the plant's
   *  windows: out (the giving windows' units) and in (the taking windows', already in iexUsedKwh and solarUsedKwh) */
  deliveredKwh: number; overCapKwh: number; movedOutKwh: number; movedInKwh: number;
  /** the month before's consumption isn't known, so its banking isn't either */
  bankUnknown: boolean;
  /** this month's meter is short, so what it banks out isn't known */
  bankOutUnknown: boolean;
  /** days with meter data, and days the step covers (so a short meter shows) */
  withData: number; days: number;
  /** the plant has OA figures for the month (UPSLDC's account, or the forecast standing in) */
  hasOa: boolean;
  /** where the step's consumption came from: the meter, the forecast, or (a plant whose meter reads wrong, at a
   *  finished month's end) its read DISCOM bill, in kWh */
  source: 'meter' | 'forecast' | 'bill' | null;
  /** the read bill's number, when the bill stands in for the meter */
  billNo?: string | null;
}

export interface GroupSummary {
  rows: GroupPlantRow[];
  /** every plant together: the buckets' figures plus the consumption of plants without OA (all from the grid) */
  total: { demandKwh: number; iexUsedKwh: number; solarUsedKwh: number; usedKwh: number; gridKwh: number;
    iexLeftKwh: number; solarLeftKwh: number; leftKwh: number; deliveredKwh: number;
    bankKwh: number; bankUsedKwh: number; bankLeftKwh: number; bankOutKwh: number;
    overCapKwh: number; movedOutKwh: number; movedInKwh: number };
  buckets: GroupBucketsData | null;
}

const dayOf = (key: string) => (key.startsWith('day=') ? key.slice(4) : null);

/**
 * The group at one step (the server shows month end, or today in the current month): the summed buckets, a row per
 * plant, and the group's totals. A plant with no OA figures still counts in consumption, all of it from the grid.
 */
export function groupSummary(plants: GroupPlantIn[], key: string): GroupSummary {
  const day = dayOf(key);
  const steps = plants.map((p) => (p.series ? oaSeriesStep(p.series, key) : null));
  const rows: GroupPlantRow[] = plants.map((p, i) => {
    const st = steps[i];
    const days = day ? Number(day.slice(8, 10)) : 0;
    if (st) {
      const t = st.total;
      return {
        // surplus credited between a plant's windows counts as the IEX or solar it is
        id: p.id, name: p.name, demandKwh: t.demandKwh, iexUsedKwh: t.iexUsedKwh + t.movedInIexKwh, solarUsedKwh: t.solarUsedKwh + t.movedInSolarKwh, gridKwh: t.gridKwh,
        iexLeftKwh: t.iexLeftKwh, solarLeftKwh: t.solarLeftKwh,
        bankKwh: t.bankKwh, bankUsedKwh: t.bankUsedKwh, bankLeftKwh: t.bankLeftKwh,
        deliveredKwh: t.deliveredKwh, overCapKwh: t.overCapKwh, movedOutKwh: t.movedOutKwh, movedInKwh: t.movedInKwh,
        // a short meter banks nothing out (its surplus isn't known)
        bankOutKwh: st.banking?.outKnown === false ? 0 : t.bankOutKwh, bankOutUnknown: st.banking?.outKnown === false,
        bankUnknown: st.banking?.known === false,
        withData: st.days.withData, days, hasOa: true, source: st.source === 'forecast' ? 'forecast' : st.source === 'bill' ? 'bill' : 'meter',
        billNo: st.bill?.no ?? null,
      };
    }
    const kwh = p.series ? meteredKwh(p.series, day) : 0;
    const withData = p.series ? p.series.meterDates.filter((d) => !day || d <= day).length : 0;
    return { id: p.id, name: p.name, demandKwh: kwh, iexUsedKwh: 0, solarUsedKwh: 0, gridKwh: kwh, iexLeftKwh: 0, solarLeftKwh: 0,
      bankKwh: 0, bankUsedKwh: 0, bankLeftKwh: 0, bankOutKwh: 0, deliveredKwh: 0, overCapKwh: 0, movedOutKwh: 0, movedInKwh: 0, bankUnknown: false, bankOutUnknown: false, withData, days, hasOa: false, source: null };
  });
  const sum = (f: (r: GroupPlantRow) => number) => rows.reduce((a, r) => a + f(r), 0);
  const iexUsedKwh = sum((r) => r.iexUsedKwh), solarUsedKwh = sum((r) => r.solarUsedKwh);
  const iexLeftKwh = sum((r) => r.iexLeftKwh), solarLeftKwh = sum((r) => r.solarLeftKwh);
  const bankKwh = sum((r) => r.bankKwh), bankUsedKwh = sum((r) => r.bankUsedKwh), bankLeftKwh = sum((r) => r.bankLeftKwh);
  const movedInKwh = sum((r) => r.movedInKwh);
  return {
    rows: rows.sort((a, b) => b.demandKwh - a.demandKwh),
    total: {
      demandKwh: sum((r) => r.demandKwh), iexUsedKwh, solarUsedKwh, usedKwh: iexUsedKwh + bankUsedKwh + solarUsedKwh, gridKwh: sum((r) => r.gridKwh),
      iexLeftKwh, solarLeftKwh, leftKwh: iexLeftKwh + bankLeftKwh + solarLeftKwh,
      deliveredKwh: sum((r) => r.deliveredKwh),
      bankKwh, bankUsedKwh, bankLeftKwh, bankOutKwh: sum((r) => r.bankOutKwh),
      overCapKwh: sum((r) => r.overCapKwh), movedOutKwh: sum((r) => r.movedOutKwh), movedInKwh,
    },
    buckets: sumBuckets(steps),
  };
}

/** The step the group view opens on: today in the current month, else the month's last day. */
export function anchorKey(month: string, today: string): string {
  if (month === today.slice(0, 7)) return `day=${today}`;
  const [y, m] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `day=${month}-${String(last).padStart(2, '0')}`;
}
