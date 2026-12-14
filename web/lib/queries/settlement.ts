import 'server-only';
import type { Query } from '../db';
import { addMonths, billOfTrade, type BillMonth } from '../bill-month';
import {
  iexSettledRate, powerFactor, settledByBlock, todName, todSettlement, type SlotTariffIn, type TodSettlement, type TodSlot,
} from '../settled';
import { istToday } from '../time';
import { summarise } from './billing';
import { memoOf, once, tableExists } from './exists';
import { loadHistory } from './history';
import { obligationByMonth } from './realised';
import { meterShift } from './today';
import { loadEnergyAccount, type EnergyAccountRow } from './upsldc';

// The Energy page's Settlement tab, and its Excel export: IEX and solar from the OA month (UPSLDC's energy account,
// A and B, after STU and wheeling losses) set against the consumption month's metered demand, per UPSLDC time
// period and ToD slot. The slots are those of the month the bill is issued (consumption month + 1), from the tariff
// master, the same rows Realised savings prices with. Month chain: OA M → consumption M+1 (the bill) → issued M+2.
// The bill settles per ToD slot: settled units beyond a slot's consumption are excess, split IEX first.

export interface SettlementData {
  /** 'YYYY-MM' months: OA (IEX, solar), consumption (the bill), issue (ToD slots) */
  oaMonth: string; consumptionMonth: string; issueMonth: string;
  /** the month the ToD rows came from, when it isn't the issue month */
  tariffFrom: string | null;
  account: EnergyAccountRow[];
  settlement: TodSettlement;
  /** consumption month's metered kWh per block of the day (1–96 → index 0–95), summed over the month */
  demandByBlock: number[];
  /** settled IEX and solar spread evenly over each period's blocks (month totals per block) */
  settledBlocks: { iex: number[]; solar: number[] };
  /** the issue month's ToD slot per block, e.g. 'peak' (null where the tariff has none) */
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
  /** slots with any excess, in off-peak, normal, peak order */
  slots: (TodSlot | 'other')[];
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

function plantState(q: Query, plantId: number): Promise<string | null> {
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
  const { tariff, srcMonth } = tariffs.get(issueMonth)!;
  const mm = meter.get(consumptionMonth);
  const demandByBlock = mm?.demandByBlock ?? new Array<number>(96).fill(0);
  const settlement = todSettlement({ rows: account, demandByBlock, tariff, pf: powerFactor(state, oaMonth) });
  const slotOf = new Map(tariff.map((t) => [t.block, todName(t.tod) || null]));
  const withData = mm?.withData ?? 0;
  const iex = withData && settlement.total.excessIexKwh > EPS
    ? await iexPricing(q, plantId, oaMonth, consumptionMonth, settlement.total.iexKwh) : null;
  return {
    oaMonth, consumptionMonth, issueMonth,
    tariffFrom: srcMonth && srcMonth !== issueMonth ? srcMonth : null,
    account, settlement, demandByBlock,
    settledBlocks: settledByBlock(settlement.periods),
    slotByBlock: Array.from({ length: 96 }, (_, i) => slotOf.get(i + 1) ?? null),
    days: { withData, inRange: from <= today ? daysIn(from, to) : 0, from, to: mm?.lastDay ?? from, partial: end > today },
    iex,
  };
}

/**
 * Every bill of the plant with a UPSLDC energy account (OA month + 1), up to this month's: its settlement against
 * consumption and any excess, newest first. One query each for the accounts and the meter; one tariff lookup per
 * issue month; IEX cost only for bills with excess IEX.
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
  const [meter, state, tariffs] = await Promise.all([
    meterByBlock(q, plantId, from, to),
    plantState(q, plantId),
    tariffSlotsFor(q, plantId, issues),
  ]);

  const settled = bills.map(({ oa, bill }) => {
    const mm = meter.get(bill);
    const s = todSettlement({ rows: byOa.get(oa)!, demandByBlock: mm?.demandByBlock ?? new Array<number>(96).fill(0),
      tariff: tariffs.get(addMonths(bill, 1))?.tariff ?? [], pf: powerFactor(state, oa) });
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
