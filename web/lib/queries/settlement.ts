import 'server-only';
import type { Query } from '../db';
import { addMonths, billOfTrade, type BillMonth } from '../bill-month';
import {
  iexSettledRate, powerFactor, settledByBlock, STU_LOSS, todName, todSettlement, WHEELING_LOSS, type SlotTariffIn, type TodSettlement,
} from '../settled';
import { buyRows } from './exchange';
import { istToday } from '../time';
import { projectedDemand } from '../oa-timeline';
import { billInKwh, type OaSeries, type OaSeriesMonth } from '../oa-series';
import { meterFault } from '../meter-faults';
import { summarise } from './billing';
import { memoOf, once, tableExists } from './exists';
import { loadHistory } from './history';
import { obligationByMonth, loadRealisedInputs, type RealisedInputs } from './realised';
import { discomSetOff } from '../oa-buckets';
import { meterShift } from './today';
import { loadEnergyAccount, type EnergyAccountRow } from './upsldc';
import { slotBlocks, type BillTodIn } from '../bill-savings';
import { bankChain, bankInFor, bankingOf, capBillOf, meterCovers, oaMonthCap, windowBlocks, type BankState, type ChainMonthIn, type OaBanking } from '../oa-banking';
import {
  billBuckets, fixBillTodHours, meterEnd, oaBuckets, billHoursFromTariff, pickBillWindows, slabName, upWindowsFor, windowSettlement, windowsFromPeriods, windowsFromTariff,
  type BucketRowIn, type BucketWindowIn, type OaBucket, type OaBucketTotal, type OaSources,
} from '../oa-buckets';

// The Energy page's Settlement tab, and its Excel export: IEX and solar from the OA month (UPSLDC's energy account,
// A and B, after STU and wheeling losses) set against the consumption month's metered demand, per UPSLDC time
// period and ToD window. The windows are the DISCOM bill's for the consumption month (billWindows), the same as the
// Overview's OA buckets, so the two always agree. Month chain: OA M → consumption M+1 (the bill) → issued M+2.
// The bill settles per window: settled units beyond a window's consumption are excess, split IEX first. Windows with
// no name of their own take it from the issue month's tariff.

export interface SettlementData {
  /** 'YYYY-MM' months: OA (IEX, solar), consumption (the bill), issue */
  oaMonth: string; consumptionMonth: string; issueMonth: string;
  /** where the ToD windows came from */
  windowsFrom: OaBucketsData['windowsFrom'];
  account: EnergyAccountRow[];
  settlement: TodSettlement;
  /** consumption month's metered kWh per block of the day (1–96 → index 0–95), summed over the month */
  demandByBlock: number[];
  /** settled IEX and solar spread evenly over each period's blocks (month totals per block) */
  settledBlocks: { iex: number[]; solar: number[] };
  /** the ToD name of the window each block is in, e.g. 'peak' (null where it has none) */
  slotByBlock: (string | null)[];
  /** consumption month: days with meter data, the days in range, and the last day read */
  days: { withData: number; inRange: number; from: string; to: string; partial: boolean };
  /** the OA month's IEX cost and its rate per settled IEX kWh (incl. CSS), loaded only when there is excess IEX */
  iex: IexPricing | null;
}

export interface IexPricing {
  /** IEX cost before CSS: the obligation reports (else the Billing page's figure) */
  costRs: number;
  /** ₹ per settled IEX kWh, CSS included (lib/settled.ts iexSettledRate) */
  rate: number | null;
  source: 'obligation' | 'billing';
}

/** One bill in the plant's history of excess (the Settlement tab's "Bills with excess" card). */
export interface ExcessBill {
  bill: string; oaMonth: string;
  /** consumption month not over yet: excess is provisional */
  partial: boolean;
  daysWithData: number; daysTo: string | null;
  consumptionKwh: number; settledKwh: number; gridKwh: number;
  excessKwh: number; excessIexKwh: number; excessSolarKwh: number;
  excessIexRs: number | null;
  /** the bill's ToD windows with any excess, e.g. "11:00–17:00" */
  slots: string[];
}

const lastDay = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};
const daysIn = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
const EPS = 0.5;   // kWh: below this is rounding, not excess

interface MeterMonth { demandByBlock: number[]; withData: number; lastDay: string | null }

/**
 * The plant meter's kWh per block of the day, summed per month ('YYYY-MM'), with the days that have readings.
 * Same readings and bucketing as the Energy page (loadHistory): the plant's own plant_processed_meter_data,
 * bucketed by the shifted IST timestamp.
 */
export async function meterByBlock(q: Query, plantId: number, from: string, to: string): Promise<Map<string, MeterMonth>> {
  // one statement: the readings are scanned once (the CTE is materialised), for both the blocks and the days
  const rows = await q<{ ym: string; block: number | null; kwh: number | null; n: number | null; last: string | null }>(`
    WITH m AS MATERIALIZED (
      SELECT kwh_delta, (meter_timestamp AT TIME ZONE 'Asia/Kolkata') - $4::interval AS t
        FROM plant_processed_meter_data
       WHERE plant_id = $1 AND date BETWEEN $2::date - 1 AND $3::date + 1),
    r AS (SELECT * FROM m WHERE t::date BETWEEN $2::date AND $3::date)
    SELECT to_char(t, 'YYYY-MM') AS ym, (extract(hour FROM t) * 4 + floor(extract(minute FROM t) / 15) + 1)::int AS block,
           sum(kwh_delta)::float8 AS kwh, NULL::int AS n, NULL::text AS last
      FROM r GROUP BY 1, 2
    UNION ALL
    SELECT to_char(t, 'YYYY-MM'), NULL, NULL, count(DISTINCT t::date)::int, max(t::date)::text
      FROM r GROUP BY 1`, [plantId, from, to, meterShift()]);
  const blocks = rows.filter((r) => r.block != null) as { ym: string; block: number; kwh: number }[];
  const days = rows.filter((r) => r.block == null) as { ym: string; n: number; last: string }[];
  const out = new Map<string, MeterMonth>();
  const get = (ym: string) => {
    let v = out.get(ym);
    if (!v) { v = { demandByBlock: new Array<number>(96).fill(0), withData: 0, lastDay: null }; out.set(ym, v); }
    return v;
  };
  for (const r of blocks) if (r.block >= 1 && r.block <= 96) get(r.ym).demandByBlock[r.block - 1]! += r.kwh || 0;
  for (const r of days) { const v = get(r.ym); v.withData = r.n; v.lastDay = r.last; }
  return out;
}

/**
 * Each issue month's ToD slot per block, from the tariff master (app_bill_tariff), and the month the rows came from.
 * One query for any number of months. app_bill_tariff takes about 0.1 s a month, so results are kept for
 * TARIFF_TTL in this server process: tariffs change rarely, and a change shows within that time. Callers have
 * already checked the user can see the plant; an empty answer (no rows, or no access) is never kept.
 */
const TARIFF_TTL = 15 * 60_000;
type Slots = { tariff: SlotTariffIn[]; srcMonth: string | null };
const tariffCache = new Map<string, { at: number; v: Slots }>();

export async function tariffSlotsFor(q: Query, plantId: number, issueMonths: string[]): Promise<Map<string, Slots>> {
  const now = Date.now();
  const key = (m: string) => `${plantId}:${m}`;
  const out = new Map<string, Slots>();
  for (const m of issueMonths) {
    const c = tariffCache.get(key(m));
    if (c && now - c.at < TARIFF_TTL) out.set(m, c.v);
  }
  const todo = issueMonths.filter((m) => !out.has(m));
  const rows = todo.length ? await q<{ m: string; block: number; tod: string | null; base_rate: number | null; src_year: number | null; src_month: number | null }>(
    `SELECT to_char(k, 'YYYY-MM') AS m, t.block, t.tod, t.base_rate::float8 AS base_rate, t.src_year, t.src_month
       FROM unnest($2::date[]) AS k CROSS JOIN LATERAL app_bill_tariff($1, k) t ORDER BY 1, t.block`,
    [plantId, todo.map((m) => `${m}-15`)]) : [];
  for (const m of todo) {
    const mine = rows.filter((r) => r.m === m);
    const src = mine.find((r) => r.src_year && r.src_month);
    const v: Slots = {
      tariff: mine.map((r) => ({ block: r.block, tod: r.tod, baseRate: r.base_rate })),
      srcMonth: src ? `${src.src_year}-${String(src.src_month).padStart(2, '0')}` : null,
    };
    out.set(m, v);
    if (mine.length) tariffCache.set(key(m), { at: now, v });
  }
  if (tariffCache.size > 2000) for (const [k, c] of tariffCache) if (now - c.at >= TARIFF_TTL) tariffCache.delete(k);
  return out;
}

export function plantState(q: Query, plantId: number): Promise<string | null> {
  return once(q, `state:${plantId}`, async () => {
    const [r] = await q<{ state: string | null }>('SELECT state FROM plant WHERE plant_id = $1', [plantId]);
    return r?.state ?? null;
  });
}

/**
 * Each OA month's IEX cost as Realised savings takes it: the obligation reports (reports, statements, trade-priced
 * days), else, for a month with none of those, the Billing page's figure. Three queries for any number of months;
 * the Billing figure (a full meter and price load) only for such a month, which is rare. Memoised per transaction,
 * so the Settlement tab and its history price a month once.
 */
function iexCosts(q: Query, plantId: number, oaMonths: string[]): Promise<Map<string, IexCost>> {
  const memo = memoOf(q);
  const key = (m: string) => `iex:${plantId}:${m}`;
  const months = [...new Set(oaMonths)].sort();
  const todo = months.filter((m) => !memo.has(key(m)));
  if (todo.length) {
    const batch = fetchIexCosts(q, plantId, todo);
    for (const m of todo) memo.set(key(m), batch.then((r) => r.get(m)!));
  }
  return Promise.all(months.map(async (m) => [m, (await memo.get(key(m))) as IexCost] as const)).then((e) => new Map(e));
}

type IexCost = { costRs: number; source: IexPricing['source'] };

async function fetchIexCosts(q: Query, plantId: number, months: string[]): Promise<Map<string, IexCost>> {
  const out = new Map<string, IexCost>();
  const today = istToday();
  const clip = (d: string) => (d > today ? today : d);
  const ob = await obligationByMonth(q, plantId, `${months[0]}-01`, clip(lastDay(months[months.length - 1]!)));
  for (const m of months) {
    const o = ob.get(m);
    if (o && (o.reportDays > 0 || o.missing.length > 0)) { out.set(m, { costRs: o.costRs, source: 'obligation' }); continue; }
    const from = `${m}-01`, to = clip(lastDay(m));
    const h = from <= to ? await loadHistory(q, plantId, { from, to, preset: null, clamped: false }, { prices: false }) : null;
    out.set(m, { costRs: h ? summarise(h.days).exchangeCostRs : 0, source: 'billing' });
  }
  return out;
}

/** The OA month's IEX cost, as Realised savings takes it, and its rate per settled IEX kWh incl. CSS. */
export async function iexPricing(q: Query, plantId: number, oaMonth: string, _bill: string, iexSettledKwh: number): Promise<IexPricing> {
  const c = (await iexCosts(q, plantId, [oaMonth])).get(oaMonth)!;
  return { costRs: c.costRs, rate: iexSettledRate(c.costRs, iexSettledKwh), source: c.source };
}

/** Null when UPSLDC's energy account for the bill's OA month isn't loaded. */
export async function loadSettlement(q: Query, plantId: number, bm: BillMonth): Promise<SettlementData | null> {
  const oaMonth = bm.trade.from.slice(0, 7);
  const consumptionMonth = bm.bill;
  const issueMonth = addMonths(consumptionMonth, 1);
  const [y, m] = oaMonth.split('-').map(Number) as [number, number];
  const account = await loadEnergyAccount(q, plantId, y, m);
  if (!account.length) return null;

  const today = istToday();
  const from = `${consumptionMonth}-01`;
  const end = lastDay(consumptionMonth);
  const to = end > today ? today : end;

  const [tariffs, state, meter] = await Promise.all([
    tariffSlotsFor(q, plantId, [issueMonth]),
    plantState(q, plantId),
    from <= today ? meterByBlock(q, plantId, from, to) : Promise.resolve(new Map<string, MeterMonth>()),
  ]);
  const { tariff } = tariffs.get(issueMonth)!;
  const mm = meter.get(consumptionMonth);
  const demandByBlock = mm?.demandByBlock ?? new Array<number>(96).fill(0);
  const win = (await billWindows(q, plantId, [{ month: consumptionMonth, oaPeriods: account.map((r) => r.time_period) }])).get(consumptionMonth)!;
  const settlement = windowSettlement(todSettlement({ rows: account, demandByBlock, tariff, pf: powerFactor(state, oaMonth) }),
    { windows: win.windows, demandByBlock, nameOfBlock: blockNames(tariff) });
  const slotOf = new Map(settlement.slots.flatMap((s) => (s.blocks ?? []).map((b) => [b, s.name?.toLowerCase() ?? null] as const)));
  const withData = mm?.withData ?? 0;
  const iex = withData && settlement.total.excessIexKwh > EPS
    ? await iexPricing(q, plantId, oaMonth, consumptionMonth, settlement.total.iexKwh) : null;
  return {
    oaMonth, consumptionMonth, issueMonth,
    windowsFrom: win.from,
    account, settlement, demandByBlock,
    settledBlocks: settledByBlock(settlement.periods),
    slotByBlock: Array.from({ length: 96 }, (_, i) => slotOf.get(i + 1) ?? null),
    days: { withData, inRange: from <= today ? daysIn(from, to) : 0, from, to: mm?.lastDay ?? from, partial: end > today },
    iex,
  };
}

/**
 * Every bill of the plant with a UPSLDC energy account (OA month + 1), up to this month's: its settlement against
 * consumption and any excess, newest first, in the same ToD windows as loadSettlement. One query each for the
 * accounts and the meter; one tariff lookup per issue month; IEX cost only for bills with excess IEX.
 */
export async function loadExcessHistory(q: Query, plantId: number): Promise<ExcessBill[]> {
  if (!(await tableExists(q, 'upsldc_energy_account'))) return [];
  const today = istToday();
  const current = today.slice(0, 7);
  const rows = await q<EnergyAccountRow & { ym: string }>(`
    SELECT to_char(make_date(year, month, 1), 'YYYY-MM') AS ym, time_period, inter_state_schedule_mwh, intra_state_share_mwh,
           total_share_mwh, total_share_after_losses_mwh, report_version
      FROM upsldc_energy_account WHERE plant_id = $1 ORDER BY year, month, row_no`, [plantId]);
  const byOa = new Map<string, EnergyAccountRow[]>();
  for (const r of rows) { const a = byOa.get(r.ym) ?? []; a.push(r); byOa.set(r.ym, a); }
  const bills = [...byOa.keys()].map((oa) => ({ oa, bill: billOfTrade(`${oa}-01`) })).filter((b) => b.bill <= current);
  if (!bills.length) return [];

  const from = `${bills[0]!.bill}-01`;
  const lastEnd = lastDay(bills[bills.length - 1]!.bill);
  const to = lastEnd > today ? today : lastEnd;
  const issues = [...new Set(bills.map((b) => addMonths(b.bill, 1)))];
  const [meter, state, tariffs, windows] = await Promise.all([
    meterByBlock(q, plantId, from, to),
    plantState(q, plantId),
    tariffSlotsFor(q, plantId, issues),
    billWindows(q, plantId, bills.map(({ oa, bill }) => ({ month: bill, oaPeriods: byOa.get(oa)!.map((r) => r.time_period) }))),
  ]);

  const settled = bills.map(({ oa, bill }) => {
    const mm = meter.get(bill);
    const demandByBlock = mm?.demandByBlock ?? new Array<number>(96).fill(0);
    const tariff = tariffs.get(addMonths(bill, 1))?.tariff ?? [];
    const s = windowSettlement(todSettlement({ rows: byOa.get(oa)!, demandByBlock, tariff, pf: powerFactor(state, oa) }),
      { windows: windows.get(bill)!.windows, demandByBlock, nameOfBlock: blockNames(tariff) });
    // with no meter data every settled unit would look like excess: report none
    const withData = mm?.withData ?? 0;
    return { oa, bill, mm, withData, s, excessIexKwh: withData > 0 ? s.total.excessIexKwh : 0 };
  });
  // IEX cost only for the OA months with excess IEX, all in one lookup
  const costs = await iexCosts(q, plantId, settled.filter((b) => b.excessIexKwh > EPS).map((b) => b.oa));

  const out: ExcessBill[] = [];
  for (const { oa, bill, mm, withData, s, excessIexKwh } of settled) {
    const t = s.total;
    const has = withData > 0;
    const c = costs.get(oa);
    const rate = c ? iexSettledRate(c.costRs, t.iexKwh) : null;
    const excessIexRs = excessIexKwh > EPS && rate != null ? excessIexKwh * rate : null;
    out.push({
      bill, oaMonth: oa, partial: lastDay(bill) > today, daysWithData: withData, daysTo: mm?.lastDay ?? null,
      consumptionKwh: t.demandKwh, settledKwh: t.settledKwh, gridKwh: has ? t.gridKwh : 0,
      excessKwh: has ? t.excessKwh : 0, excessIexKwh, excessSolarKwh: has ? t.excessSolarKwh : 0, excessIexRs,
      slots: has ? s.slots.filter((x) => x.excessKwh > EPS).map((x) => x.slot) : [],
    });
  }
  return out.reverse();
}

// ---------------------------------------------------------------- the Overview's OA buckets

export interface OaBucketsData {
  oaMonth: string; consumptionMonth: string;
  /** where the windows came from: the DISCOM tariff on file (state_grid_discom_tariff), the month's read DISCOM bill,
   *  the plant's latest bill in the same season,
   *  UPSLDC's periods for the consumption month, the season's default (UP) or the OA month's own periods */
  windowsFrom: 'tariff' | 'bill' | 'plant-bill' | 'upsldc' | 'season' | 'oa';
  /** 'bill': the read DISCOM bill's consumption and line loss, kVAh (its grid is the bill's billable units);
   *  'meter': the plant meter's kWh over each window (this month, or a month whose bill isn't read);
   *  'forecast': the OA month has no UPSLDC account yet, so its day-ahead forecast stands in */
  source: 'bill' | 'meter' | 'forecast';
  /** read DISCOM bill: its number, date and power factor (kWh = kVAh × PF) */
  bill: { no: string | null; date: string | null; pf?: number | null } | null;
  buckets: OaBucket[]; total: OaBucketTotal;
  /** consumption month: days with meter data, the last day read, and whether the month is still running */
  days: { withData: number; to: string | null; partial: boolean };
  /** set for an as-of view: the day the consumption counts up to (month-to-date through it); the OA is the whole month's */
  day?: string;
  /** consumption projected past the meter: the days projected, at the daily average of the current month's `basisDays`
   *  days with meter data. Null when nothing is projected (the meter stands, or there's no meter data to average). */
  projected: { days: number; basisDays: number } | null;
  /** solar banking (lib/oa-banking.ts): banked in from the month before, used, lapsed, and banked out to the next.
   *  Null for a plant without solar. */
  banking?: OaBanking | null;
}

export interface BillWindows { windows: BucketWindowIn[]; from: OaBucketsData['windowsFrom'] }

/**
 * The DISCOM's ToD windows per month from the tariff on file (state_grid_discom_tariff, a ToD type per block): the
 * plant's own rows; for a month it has none, the windows most of the state's other plants have on file for it (the
 * DISCOM's windows are the state's). Read once per transaction.
 */
export function tariffWindows(q: Query, plantId: number): Promise<Map<string, BucketWindowIn[]>> {
  return once(q, `tariff-windows:${plantId}`, async () => {
    const out = new Map<string, BucketWindowIn[]>();
    if (!(await tableExists(q, 'state_grid_discom_tariff'))) return out;
    const state = await plantState(q, plantId);
    const rows = await q<{ p: number; m: string; block: number; tod_type: string }>(
      `SELECT plant_id AS p, to_char(make_date(year, month, 1), 'YYYY-MM') AS m, block, tod_type
         FROM state_grid_discom_tariff
        WHERE tod_type IS NOT NULL AND (plant_id = $1 OR ($2::text IS NOT NULL AND lower(state) = lower($2::text)))`,
      [plantId, state]);
    const byPlantMonth = new Map<string, { block: number; tod_type: string }[]>();
    for (const r of rows) {
      const k = `${r.p}|${r.m}`;
      byPlantMonth.set(k, [...(byPlantMonth.get(k) ?? []), r]);
    }
    const others = new Map<string, Map<string, { n: number; w: BucketWindowIn[] }>>();
    for (const [k, blocks] of byPlantMonth) {
      const [p, m] = k.split('|') as [string, string];
      const w = windowsFromTariff(blocks);
      if (!w || w.length < 2) continue;
      if (Number(p) === plantId) { out.set(m, w); continue; }
      const sets = others.get(m) ?? new Map<string, { n: number; w: BucketWindowIn[] }>();
      const key = w.map((x) => x.hours).join('|');
      sets.set(key, { n: (sets.get(key)?.n ?? 0) + 1, w });
      others.set(m, sets);
    }
    for (const [m, sets] of others) {
      if (out.has(m)) continue;
      const best = [...sets.values()].sort((a, b) => b.n - a.n)[0];
      if (best) out.set(m, best.w);
    }
    return out;
  });
}

/** A read bill's ToD rows with their hours put right: the tariff's hours for the month where it has the same number of
 *  windows (billHoursFromTariff), else the summer misprint fix (fixBillTodHours). */
export async function billTodHours<T extends { tod: number; hours: string | null }>(
  q: Query, plantId: number, month: string, rows: readonly T[], up: boolean,
): Promise<T[]> {
  const t = (await tariffWindows(q, plantId)).get(month);
  return t && t.length === rows.length ? billHoursFromTariff(rows, t) : fixBillTodHours(month, rows, up);
}

/** Each consumption month's ToD windows (see OaBucketsData.windowsFrom), in the order the bill lists them: the
 *  DISCOM tariff on file for the month (a ToD type per block); else the month's read bill; else the plant's latest read bill in the same season (October–February or March–September:
 *  the DISCOM keeps a plant's windows, and its slabs change by season); else UPSLDC's periods for the month; else the
 *  season's default (UP); else the OA month's own periods (`oaPeriods`). Windows from a bill carry its slab's ToD
 *  name. Two queries at most, for any number of months, each made once per transaction. */
export async function billWindows(q: Query, plantId: number, months: { month: string; oaPeriods: string[] }[]): Promise<Map<string, BillWindows>> {
  const out = new Map<string, BillWindows>();
  // the DISCOM tariff on file (a ToD type per block, per month) comes first: its windows stand for the whole month
  const tariff = await tariffWindows(q, plantId);
  for (const { month } of months) {
    const w = tariff.get(month);
    if (w) out.set(month, { windows: w, from: 'tariff' });
  }
  if (months.every((m) => out.has(m.month))) return out;
  const up = /uttar pradesh/i.test((await plantState(q, plantId)) ?? '');
  const rows = !(await tableExists(q, 'electricity_bill_reading_tod')) ? []
    : await once(q, `billtod:${plantId}`, () => q<{ m: string; tod: number; hours: string | null; slab_pct: number | null }>(
      `SELECT to_char(consumption_month, 'YYYY-MM') AS m, tod, hours, slab_pct::float8 AS slab_pct
         FROM electricity_bill_reading_tod WHERE plant_id = $1 AND hours IS NOT NULL
        ORDER BY consumption_month DESC, tod`, [plantId]));
  const putHours = <T extends { tod: number; hours: string | null }>(m: string, r: readonly T[]) => {
    const t = tariff.get(m);
    return t && t.length === r.length ? billHoursFromTariff(r, t) : fixBillTodHours(m, r, up);
  };
  const byMonth = new Map<string, typeof rows>();
  for (const r of rows) if (slotBlocks(r.hours).length) byMonth.set(r.m, [...(byMonth.get(r.m) ?? []), r]);
  const usable = [...byMonth]
    .filter(([, r]) => r.length >= 2)
    .map(([m, r]) => [m, putHours(m, r)] as const);   // newest first
  for (const { month } of months) {
    if (out.has(month)) continue;
    const pick = pickBillWindows(month, usable, up);
    if (pick) out.set(month, { windows: pick[1].map((r) => ({ tod: r.tod, hours: r.hours!, name: slabName(r.slab_pct) })),
      from: pick[0] === month ? 'bill' : 'plant-bill' });
  }
  const todo = months.filter((m) => !out.has(m.month));
  if (!todo.length) return out;
  const own = !(await tableExists(q, 'upsldc_energy_account')) ? []
    : await once(q, `upsldc-periods:${plantId}`, () => q<{ m: string; p: string }>(
      `SELECT to_char(make_date(year, month, 1), 'YYYY-MM') AS m, time_period AS p
         FROM upsldc_energy_account WHERE plant_id = $1 ORDER BY year, month, row_no`, [plantId]));
  for (const { month, oaPeriods } of todo) {
    const mine = own.filter((r) => r.m === month).map((r) => r.p);
    out.set(month, mine.length ? { windows: windowsFromPeriods(mine), from: 'upsldc' }
      : up ? { windows: upWindowsFor(month), from: 'season' } : { windows: windowsFromPeriods(oaPeriods), from: 'oa' });
  }
  return out;
}

/**
 * The consumption month's OA buckets (lib/oa-buckets.ts): the OA month's IEX and solar per DISCOM ToD window, drawn
 * down by the month's metered consumption. `pre` passes what loadSettlement has already read for the same month.
 * `asOf` (a day of this month, so far) counts the consumption only up to that day, so the buckets show the month to
 * date as it stood then: the OA stock is the whole month's, so what's left refills as the day goes back.
 * Null when UPSLDC's account for the OA month isn't loaded.
 */
export async function loadOaBuckets(q: Query, plantId: number, consumptionMonth: string,
  pre?: { account: EnergyAccountRow[]; demandByBlock: number[]; withData: number; lastDay: string | null }, asOf?: string): Promise<OaBucketsData | null> {
  const oaMonth = addMonths(consumptionMonth, -1);
  const today = istToday();
  const from = `${consumptionMonth}-01`;
  const end = lastDay(consumptionMonth);
  const to = meterEnd(end, today, asOf);
  const current = today.slice(0, 7);
  // a month after this one has no meter yet: its consumption is projected from this month's daily average. A day after
  // today (this month) is metered to today, then projected at the same average up to that day.
  const future = consumptionMonth > current;
  const ahead = future ? Number(end.slice(8, 10)) : asOf && asOf > today ? Number(asOf.slice(8, 10)) - Number(today.slice(8, 10)) : 0;
  let account = pre?.account;
  if (!account) {
    const [y, m] = oaMonth.split('-').map(Number) as [number, number];
    account = await loadEnergyAccount(q, plantId, y, m);
  }
  const issueMonth = addMonths(consumptionMonth, 1);
  const nameOfBlock = blockNames((await tariffSlotsFor(q, plantId, [issueMonth])).get(issueMonth)?.tariff ?? []);
  const partial = end > today;
  // solar banked in from the month before (none for a plant without solar: the chain is empty)
  const chain = await loadBankChain(q, plantId);
  const bank = chain.size ? chain.get(consumptionMonth) ?? null : undefined;
  const banking = (total: OaBucketTotal, outKnown = true) => (bank === undefined ? null : bankingOf(bank, total, outKnown));

  // a month whose OA adjustment bill has been read: the bill's own figures
  if (account.length && !partial && await tableExists(q, 'electricity_bill_reading')) {
    const [r] = await q<{ kind: string; bill_no: string | null; bill_date: string | null; line_loss_pct: number | null; power_factor: number | null }>(
      `SELECT kind, bill_no, to_char(bill_date, 'YYYY-MM-DD') AS bill_date, line_loss_pct::float8 AS line_loss_pct,
              power_factor::float8 AS power_factor
         FROM electricity_bill_reading WHERE plant_id = $1 AND consumption_month = $2::date`, [plantId, from]);
    if (r?.kind === 'oa_adjustment') {
      const tod = await q<BillTodIn & { prev_kvah: number | null }>(
        `SELECT tod, hours, consumption_kvah::float8 AS consumption_kvah, extra_prev_kvah::float8 AS extra_prev_kvah,
                prev_kvah::float8 AS prev_kvah,
                billable_kvah::float8 AS billable_kvah, NULL::float8 AS oa_periphery_kwh, NULL::float8 AS available_kvah,
                adjusted_kvah::float8 AS adjusted_kvah, slab_pct::float8 AS slab_pct, NULL::float8 AS rate, NULL::float8 AS amount_rs
           FROM electricity_bill_reading_tod WHERE plant_id = $1 AND consumption_month = $2::date ORDER BY tod`, [plantId, from]);
      if (tod.length >= 2 && tod.every((t) => t.hours && t.consumption_kvah != null)) {
        const up = /uttar pradesh/i.test((await plantState(q, plantId)) ?? '');
        const fixed = await billTodHours(q, plantId, consumptionMonth, tod, up);
        const pf = r.power_factor && r.power_factor > 0 ? r.power_factor : 1;
        // banked kWh in the bill's kVAh: ÷ PF; with banking, it replaces the bill's "extra purchased" as carried in
        const bankIn = bank === undefined ? undefined : bank?.known ? bankInFor(bank.parcels, windowBlocks(fixed), 1 / pf) : new Map<number, number>();
        const { buckets, total } = billBuckets({ tod: fixed, rows: account, lineLossPct: r.line_loss_pct, pf: r.power_factor, nameOfBlock, bankIn });
        return { oaMonth, consumptionMonth, windowsFrom: 'bill', source: 'bill', bill: { no: r.bill_no, date: r.bill_date, pf: r.power_factor },
          buckets, total, days: { withData: 0, to: null, partial: false }, projected: null, banking: banking(total) };
      }
    }
  }

  const [win, meter] = await Promise.all([
    billWindows(q, plantId, [{ month: consumptionMonth, oaPeriods: account.map((r) => r.time_period) }]).then((w) => w.get(consumptionMonth)!),
    // a later month reads this month's meter (through today), for the average it's projected from
    pre ? Promise.resolve(null) : meterByBlock(q, plantId, future ? `${current}-01` : from, to),
  ]);
  const mm = meter?.get(consumptionMonth);
  const basis = meter?.get(current) ?? null;
  const metered = pre?.demandByBlock ?? mm?.demandByBlock ?? new Array<number>(96).fill(0);
  const demandByBlock = projectedDemand(metered, basis, ahead);
  // no UPSLDC account for the OA month yet: the day-ahead forecast stands in, per DISCOM window (all models)
  const forecasted = !account.length;
  const rows = forecasted ? await forecastRows(q, plantId, oaMonth, win.windows) : account;
  if (!rows.length) return null;
  const bankIn = bank?.known ? bankInFor(bank.parcels, windowBlocks(win.windows)) : undefined;
  const cap = await loadCap(q, plantId, oaMonth, win.windows);
  const { buckets, total } = oaBuckets({ windows: win.windows, rows, demandByBlock, nameOfBlock, bankIn, cap });
  return {
    oaMonth, consumptionMonth, windowsFrom: win.from, source: forecasted ? 'forecast' : 'meter', bill: null, buckets, total,
    // a short meter banks nothing: its surplus can't be told from missing data (the days so far, today at most)
    banking: banking(total, future || meterCovers(pre?.withData ?? mm?.withData ?? 0, daysIn(from, to) - (to === today ? 1 : 0))),
    days: { withData: pre?.withData ?? mm?.withData ?? 0, to: pre ? pre.lastDay : mm?.lastDay ?? null, partial },
    projected: ahead > 0 && basis && basis.withData > 0 ? { days: ahead, basisDays: basis.withData } : null,
    ...(asOf ? { day: asOf } : {}),
  };
}

/** A plant's read OA adjustment bill for a consumption month: its ToD rows (hours put right) and PF; null if none. */
async function readOaBill(q: Query, plantId: number, month: string): Promise<{ tod: (BillTodIn & { prev_kvah: number | null })[]; pf: number | null } | null> {
  if (!(await tableExists(q, 'electricity_bill_reading'))) return null;
  const [r] = await q<{ power_factor: number | null }>(
    `SELECT power_factor::float8 AS power_factor FROM electricity_bill_reading
      WHERE plant_id = $1 AND consumption_month = $2::date AND kind = 'oa_adjustment'`, [plantId, `${month}-01`]);
  if (!r) return null;
  const tod = await q<BillTodIn & { prev_kvah: number | null }>(
    `SELECT tod, hours, consumption_kvah::float8 AS consumption_kvah, extra_prev_kvah::float8 AS extra_prev_kvah,
            prev_kvah::float8 AS prev_kvah,
            billable_kvah::float8 AS billable_kvah, NULL::float8 AS oa_periphery_kwh, NULL::float8 AS available_kvah,
            adjusted_kvah::float8 AS adjusted_kvah, slab_pct::float8 AS slab_pct, NULL::float8 AS rate, NULL::float8 AS amount_rs
       FROM electricity_bill_reading_tod WHERE plant_id = $1 AND consumption_month = $2::date ORDER BY tod`, [plantId, `${month}-01`]);
  if (!tod.length) return null;
  const up = /uttar pradesh/i.test((await plantState(q, plantId)) ?? '');
  return { tod: await billTodHours(q, plantId, month, tod, up), pf: r.power_factor };
}

/** The cap on each window's OA (lib/oa-banking.ts oaMonthCap): the OA month's consumption per window, from the next
 *  bill's previous-month column, else its own read bill, else its meter. Undefined when none is known. */
async function loadCap(q: Query, plantId: number, oaMonth: string, windows: BucketWindowIn[]): Promise<Map<number, number> | undefined> {
  const today = istToday();
  const current = today.slice(0, 7);
  if (oaMonth > current) return undefined;
  const [own, next, meter] = await Promise.all([
    oaMonth < current ? readOaBill(q, plantId, oaMonth) : Promise.resolve(null),
    oaMonth < current ? readOaBill(q, plantId, addMonths(oaMonth, 1)) : Promise.resolve(null),
    meterByBlock(q, plantId, `${oaMonth}-01`, oaMonth === current ? today : lastDay(oaMonth)),
  ]);
  return oaMonthCap(windows, oaMonth, today, capBillOf(next, own), meter.get(oaMonth) ?? null, !!meterFault(plantId, oaMonth));
}

/**
 * The timeline's series (lib/oa-series.ts): the selected month's metered demand per day, and each of that month's
 * and (when current) next month's OA side. The slider works every step out from it in the browser, so one request
 * serves the whole timeline. Its steps match loadOaBuckets for the same day or month.
 */
export async function loadOaSeries(q: Query, plantId: number, month?: string): Promise<OaSeries> {
  const today = istToday();
  const current = today.slice(0, 7);
  const next = addMonths(current, 1);
  const ym = month && month <= next ? month : current;
  const isCurrent = ym === current;
  const isFuture = ym > current;
  const endDate = isCurrent ? today : lastDay(ym);
  const meterFrom = isFuture ? `${current}-01` : `${ym}-01`;
  const meterTo = isFuture ? today : endDate;
  const chain = await loadBankChain(q, plantId);
  const [thisMonth, nextMonth, meter] = await Promise.all([
    seriesMonth(q, plantId, ym, chain.size ? chain.get(ym) ?? null : null),
    // next month's banking comes from this month's projected surplus, step by step (oaSeriesStep)
    isCurrent ? seriesMonth(q, plantId, next, null) : Promise.resolve(null),
    meterDaily(q, plantId, meterFrom, meterTo),
  ]);
  // a plant whose meter is known to read wrong (lib/meter-faults.ts), or that has no meter data for the month: a finished
  // month's end comes from its read bill
  const noMeter = !meter.dates.some((d) => d.startsWith(ym));
  const billEnd = !isCurrent && !isFuture && (meterFault(plantId, ym) || noMeter) ? await loadOaBuckets(q, plantId, ym) : null;
  return {
    billEnd: billEnd?.source === 'bill' && billEnd.bill?.pf ? billInKwh(billEnd, billEnd.bill.pf) : null,
    today: isFuture ? today : endDate,
    todayIdx: isFuture ? -1 : Number(endDate.slice(8, 10)) - 1,
    partial: isFuture || lastDay(ym) > endDate,
    meterDates: meter.dates,
    meterDaily: meter.daily,
    thisMonth,
    nextMonth,
    nextDays: isCurrent ? Number(lastDay(next).slice(8, 10)) : 0,
  };
}

/** One consumption month's OA side, as loadOaBuckets reads it: its OA month's account (or the forecast), its windows. */
async function seriesMonth(q: Query, plantId: number, consumptionMonth: string, bank: BankState | null): Promise<OaSeriesMonth> {
  const oaMonth = addMonths(consumptionMonth, -1);
  const [y, m] = oaMonth.split('-').map(Number) as [number, number];
  const account = await loadEnergyAccount(q, plantId, y, m);
  const issueMonth = addMonths(consumptionMonth, 1);
  const names = blockNames((await tariffSlotsFor(q, plantId, [issueMonth])).get(issueMonth)?.tariff ?? []);
  const win = (await billWindows(q, plantId, [{ month: consumptionMonth, oaPeriods: account.map((r) => r.time_period) }])).get(consumptionMonth)!;
  const forecasted = !account.length;
  const [rows, cap] = await Promise.all([
    forecasted ? forecastRows(q, plantId, oaMonth, win.windows) : Promise.resolve(account),
    // next month's OA month is this one, still running: its cap is worked out per step (oaSeriesStep)
    oaMonth < istToday().slice(0, 7) ? loadCap(q, plantId, oaMonth, win.windows) : Promise.resolve(undefined),
  ]);
  return {
    consumptionMonth, oaMonth, windowsFrom: win.from, source: forecasted ? 'forecast' : 'meter',
    windows: win.windows, rows, names: Array.from({ length: 96 }, (_, i) => names(i + 1)), bank,
    cap: cap ? [...cap] : null,
  };
}

/** Banking chains kept for BANK_TTL in this server process (keyed by plant and day): a chain reads every month's meter
 *  since the plant's first OA month. Callers have already checked the user can see the plant. */
const BANK_TTL = 10 * 60_000;
const bankCache = new Map<string, { at: number; v: Map<string, BankState> }>();

/**
 * Solar banked into each consumption month (lib/oa-banking.ts), from the plant's first OA month up to next month:
 * every month settled as its Overview settles it at the month's end (its read OA bill, else the meter; this month
 * projected to its end, its OA from the forecast until UPSLDC's account is in). Empty for a plant without solar.
 */
export function loadBankChain(q: Query, plantId: number): Promise<Map<string, BankState>> {
  return once(q, `bank-chain:${plantId}`, async () => {
    const today = istToday();
    const key = `${plantId}:${today}`;
    const hit = bankCache.get(key);
    if (hit && Date.now() - hit.at < BANK_TTL) return hit.v;
    const v = await bankChainOf(q, plantId, today);
    for (const [k, c] of bankCache) if (Date.now() - c.at >= BANK_TTL) bankCache.delete(k);
    bankCache.set(key, { at: Date.now(), v });
    return v;
  });
}

async function bankChainOf(q: Query, plantId: number, today: string): Promise<Map<string, BankState>> {
  if (!(await tableExists(q, 'upsldc_energy_account'))) return new Map();
  const current = today.slice(0, 7);
  const acc = await q<BucketRowIn & { m: string }>(
    `SELECT to_char(make_date(year, month, 1), 'YYYY-MM') AS m, time_period,
            inter_state_schedule_mwh::float8 AS inter_state_schedule_mwh, intra_state_share_mwh::float8 AS intra_state_share_mwh
       FROM upsldc_energy_account WHERE plant_id = $1 AND make_date(year, month, 1) < $2::date
      ORDER BY year, month, row_no`, [plantId, `${current}-01`]);
  if (!acc.some((r) => (r.intra_state_share_mwh ?? 0) > 0)) return new Map();
  const accountOf = (oa: string) => acc.filter((r) => r.m === oa);
  const months: string[] = [];
  for (let m = addMonths(acc[0]!.m, 1); m <= current; m = addMonths(m, 1)) months.push(m);
  const from = `${months[0]}-01`;
  // a month before the first: the first month's OA month, for its cap
  const capFrom = `${addMonths(months[0]!, -1)}-01`;
  const bills = await tableExists(q, 'electricity_bill_reading');
  const [win, meter, readings, tods, state] = await Promise.all([
    billWindows(q, plantId, months.map((m) => ({ month: m, oaPeriods: accountOf(addMonths(m, -1)).map((r) => r.time_period) }))),
    meterByBlock(q, plantId, capFrom, today),
    bills ? q<{ m: string; line_loss_pct: number | null; power_factor: number | null }>(
      `SELECT to_char(consumption_month, 'YYYY-MM') AS m, line_loss_pct::float8 AS line_loss_pct, power_factor::float8 AS power_factor
         FROM electricity_bill_reading WHERE plant_id = $1 AND kind = 'oa_adjustment' AND consumption_month >= $2::date`, [plantId, capFrom]) : [],
    bills ? q<BillTodIn & { m: string; prev_kvah: number | null }>(
      `SELECT to_char(consumption_month, 'YYYY-MM') AS m, tod, hours, consumption_kvah::float8 AS consumption_kvah,
              extra_prev_kvah::float8 AS extra_prev_kvah, prev_kvah::float8 AS prev_kvah, billable_kvah::float8 AS billable_kvah, NULL::float8 AS oa_periphery_kwh,
              NULL::float8 AS available_kvah, adjusted_kvah::float8 AS adjusted_kvah, slab_pct::float8 AS slab_pct, NULL::float8 AS rate,
              NULL::float8 AS amount_rs
         FROM electricity_bill_reading_tod WHERE plant_id = $1 AND consumption_month >= $2::date ORDER BY consumption_month, tod`, [plantId, capFrom]) : [],
    plantState(q, plantId),
  ]);
  const up = /uttar pradesh/i.test(state ?? '');
  const tariff = await tariffWindows(q, plantId);
  const putHours = <T extends { tod: number; hours: string | null }>(m: string, r: readonly T[]) => {
    const t = tariff.get(m);
    return t && t.length === r.length ? billHoursFromTariff(r, t) : fixBillTodHours(m, r, up);
  };
  const todayDay = Number(today.slice(8, 10));
  const list: ChainMonthIn[] = [];
  for (const m of months) {
    const oa = addMonths(m, -1);
    const isCur = m === current;
    const windows = win.get(m)!.windows;
    let rows: BucketRowIn[] = accountOf(oa);
    if (!rows.length && isCur) rows = await forecastRows(q, plantId, oa, windows);
    const mm = meter.get(m);
    const days = Number(lastDay(m).slice(8, 10));
    const r = readings.find((x) => x.m === m);
    const tod = tods.filter((t) => t.m === m);
    const bill = !isCur && rows.length && r && tod.length >= 2 && tod.every((t) => t.hours && t.consumption_kvah != null)
      ? { tod: putHours(m, tod), lineLossPct: r.line_loss_pct, pf: r.power_factor } : null;
    const withData = mm?.withData ?? 0;
    // the current month: metered to today, projected to its end at its daily average (as loadOaBuckets projects it)
    const demandByBlock = isCur
      ? projectedDemand(mm?.demandByBlock ?? new Array<number>(96).fill(0), mm ?? null, days - todayDay)
      : mm?.demandByBlock ?? new Array<number>(96).fill(0);
    const complete = !!bill || (isCur ? withData > 0 && meterCovers(withData, todayDay - 1) : meterCovers(withData, days));
    // the cap: the OA month's consumption per window (this month's bill restating it, else the OA month's own bill,
    // else its meter); a bill month has its own (prev_kvah)
    const oaR = readings.find((x) => x.m === oa);
    const oaTod = tods.filter((t) => t.m === oa);
    const own = oaR && oaTod.length ? { tod: putHours(oa, oaTod), pf: oaR.power_factor } : null;
    const cap = bill ? null : oaMonthCap(windows, oa, today,
      capBillOf(r && tod.length ? { tod: putHours(m, tod), pf: r.power_factor } : null, own),
      meter.get(oa) ?? null, !!meterFault(plantId, oa));
    list.push({ month: m, windows, rows, demandByBlock, complete, provisional: isCur, bill, cap });
  }
  return bankChain(list);
}

/** The metered kWh per block for each day from `from` to `to` (both included): the days with data, in order. */
async function meterDaily(q: Query, plantId: number, from: string, to: string): Promise<{ dates: string[]; daily: number[][] }> {
  const rows = await q<{ d: string; block: number; kwh: number }>(`
    WITH m AS MATERIALIZED (
      SELECT kwh_delta, (meter_timestamp AT TIME ZONE 'Asia/Kolkata') - $4::interval AS t
        FROM plant_processed_meter_data
       WHERE plant_id = $1 AND date BETWEEN $2::date - 1 AND $3::date + 1)
    SELECT to_char(t::date, 'YYYY-MM-DD') AS d,
           (extract(hour FROM t) * 4 + floor(extract(minute FROM t) / 15) + 1)::int AS block,
           sum(kwh_delta)::float8 AS kwh
      FROM m WHERE t::date BETWEEN $2::date AND $3::date
     GROUP BY 1, 2 ORDER BY 1, 2`, [plantId, from, to, meterShift()]);
  const dates: string[] = [];
  const daily: number[][] = [];
  for (const r of rows) {
    if (dates[dates.length - 1] !== r.d) { dates.push(r.d); daily.push(new Array<number>(96).fill(0)); }
    if (r.block >= 1 && r.block <= 96) daily[daily.length - 1]![r.block - 1]! += r.kwh || 0;
  }
  return { dates, daily };
}

/** A tariff's ToD name per block, for display: "OFF_PEAK_1" → "Off-peak", "normal" → "Normal". */
export function blockNames(tariff: SlotTariffIn[]): (block: number) => string | null {
  const by = new Map(tariff.map((t) => [t.block, todName(t.tod)]));
  return (b) => { const n = by.get(b); return n ? n.charAt(0).toUpperCase() + n.slice(1) : null; };
}

/** Consumption months (newest first, up to this month) whose OA month has a UPSLDC account: the buckets' picker. */
export async function bucketMonths(q: Query, plantId: number): Promise<string[]> {
  if (!(await tableExists(q, 'upsldc_energy_account'))) return [];
  const rows = await q<{ ym: string }>(
    `SELECT DISTINCT to_char(make_date(year, month, 1), 'YYYY-MM') AS ym FROM upsldc_energy_account WHERE plant_id = $1 ORDER BY 1 DESC`, [plantId]);
  const current = istToday().slice(0, 7);
  return rows.map((r) => addMonths(r.ym, 1)).filter((m) => m <= current);
}

/**
 * The OA sources a plant has, over all its UPSLDC accounts: IEX (A) if any month has it, solar (B) likewise. Only the
 * sources the plant has are drawn, so the layout is the same from one month to the next.
 */
export async function plantOaSources(q: Query, plantId: number): Promise<OaSources> {
  if (!(await tableExists(q, 'upsldc_energy_account'))) return { iex: false, solar: false };
  const [r] = await q<{ iex: boolean; solar: boolean }>(
    `SELECT COALESCE(bool_or(inter_state_schedule_mwh > 0), false) AS iex,
            COALESCE(bool_or(intra_state_share_mwh > 0), false) AS solar
       FROM upsldc_energy_account WHERE plant_id = $1`, [plantId]);
  return { iex: !!r?.iex, solar: !!r?.solar };
}

/**
 * The OA month's open-access supply when UPSLDC's energy account isn't issued yet:
 * - IEX: actual cleared/delivered IEX purchases from `buyRows` for `oaMonth` (grossed back up by STU/wheeling
 *   so `oaBuckets` lands on the exact delivered kWh);
 * - Solar: day-ahead forecast (`processed_forecast_data`, `forecast_type = 'day_ahead'`) for `oaMonth`.
 * For IEX-only plants with no trades yet, falls back to putting `processed_forecast_data` in IEX as before.
 */
async function forecastRows(q: Query, plantId: number, oaMonth: string, windows: BucketWindowIn[]): Promise<BucketRowIn[]> {
  const from = `${oaMonth}-01`, to = lastDay(oaMonth);
  const [perBlock, iexBlocks, oaSrc] = await Promise.all([
    q<{ block: number; kwh: number }>(
      `SELECT block, (sum(value) / 4)::float8 AS kwh FROM processed_forecast_data
        WHERE plant_id = $1 AND forecast_type = 'day_ahead' AND date >= $2 AND date <= $3
        GROUP BY block`, [plantId, from, to]),
    q<{ block: number; kwh: number }>(
      `SELECT block_no AS block, sum(kwh)::float8 AS kwh
         FROM ${buyRows('b.plant_id = $1 AND b.date >= $2::date AND b.date <= $3::date')} t
        GROUP BY block_no`, [plantId, from, to]),
    plantOaSources(q, plantId),
  ]);
  if (!perBlock.length && !iexBlocks.length) return [];
  const solarKwh = new Map(perBlock.map((r) => [r.block, r.kwh]));
  const iexKwh = new Map(iexBlocks.map((r) => [r.block, r.kwh]));
  const hasIexTrades = iexBlocks.some((r) => r.kwh > 0);
  const toIex = !hasIexTrades && oaSrc.iex && !oaSrc.solar;
  const oaKeep = (1 - STU_LOSS) * (1 - WHEELING_LOSS);
  const rows: BucketRowIn[] = [];
  for (const w of windows) {
    const blocks = slotBlocks(w.hours);
    if (!blocks.length) continue;
    const forecastMwh = blocks.reduce((s, b) => s + (solarKwh.get(b) ?? 0), 0) / 1000;
    const iexMwh = hasIexTrades
      ? blocks.reduce((s, b) => s + (iexKwh.get(b) ?? 0), 0) / 1000 / oaKeep
      : (toIex ? forecastMwh : 0);
    const solarMwh = hasIexTrades ? forecastMwh : (toIex ? 0 : forecastMwh);
    // the window's first and last block as an hours range ("5 hrs to 11 hrs"), the form periodBlocks reads
    const start = Math.floor((blocks[0]! - 1) / 4);
    const end = (Math.floor((blocks[blocks.length - 1]! - 1) / 4) + 1) % 24;
    rows.push({ time_period: `${start} hrs to ${end} hrs`, inter_state_schedule_mwh: iexMwh, intra_state_share_mwh: solarMwh });
  }
  return rows;
}

/** The height scale the buckets share across months: the largest window's stored OA and its consumption, over them all. */
export type OaScale = { storedKwh: number; demandKwh: number };

/** One scale for every month's buckets, so a height means the same energy in each. Reads every bucket month. */
export async function loadOaScale(q: Query, plantId: number): Promise<OaScale> {
  const scale: OaScale = { storedKwh: 0, demandKwh: 0 };
  for (const m of await bucketMonths(q, plantId)) {
    const b = await loadOaBuckets(q, plantId, m);
    if (!b) continue;
    for (const w of b.buckets) {
      scale.storedKwh = Math.max(scale.storedKwh, w.deliveredKwh);
      scale.demandKwh = Math.max(scale.demandKwh, w.demandKwh);
    }
  }
  return scale;
}


/**
 * Realised savings inputs with what the DISCOM set off for the consumption month (`tariffMonth`): the read OA bill's
 * own settlement, else the plant meter's with the DISCOM's rules, when the month is over, the meter is sound and has
 * at least 90% of its days. Without either, every settled unit counts, as before.
 */
export async function loadRealised(q: Query, plantId: number, month: string, tariffMonth: string): Promise<RealisedInputs> {
  const inputs = await loadRealisedInputs(q, plantId, month, tariffMonth);
  const d = await loadOaBuckets(q, plantId, tariffMonth).catch(() => null);
  if (!d || d.days.partial || d.source === 'forecast') return { ...inputs, setOff: null };
  if (d.source === 'bill') return { ...inputs, setOff: discomSetOff(d.buckets, inputs.tariff, 'bill', d.bill?.no ?? null) };
  const days = Number(lastDay(tariffMonth).slice(8, 10));
  if (meterFault(plantId, tariffMonth) || d.days.withData < days * 0.9) return { ...inputs, setOff: null };
  return { ...inputs, setOff: discomSetOff(d.buckets, inputs.tariff, 'meter', null, 1 / inputs.powerFactor) };
}
