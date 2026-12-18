import 'server-only';
import type { Query } from '../db';
import { addMonths } from '../bill-month';
import { windowSettlement } from '../oa-buckets';
import { todSettlement } from '../settled';
import { settleDays, type SettledDay } from '../settled-days';
import { istToday } from '../time';
import { tableExists } from './exists';
import { billWindows } from './settlement';
import { meterShift } from './today';
import type { EnergyAccountRow } from './upsldc';

// Daily consumption, settled IEX and solar, and grid after settlement for several plants over a date range: the
// Overview's data table and its download. Each day belongs to the bill of its month (consumption month M, settled with
// OA month M − 1's UPSLDC account, in the DISCOM bill's ToD windows); lib/settled-days.ts shares the bill out.

export const MAX_RANGE_DAYS = 366;
export type DayStatus = 'settled' | 'provisional' | 'no-account';

export interface PlantDay extends SettledDay {
  plantId: number;
  /** the bill (consumption month) the day belongs to, and the OA month that settles it, 'YYYY-MM' */
  bill: string; oaMonth: string;
  status: DayStatus;
}
export interface PlantRef { plantId: number; name: string; client: string | null; clientId: number | null }

const lastDay = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

/** Plants the user can see, in client then plant order (RLS drops the rest). */
export function visiblePlants(q: Query, plantIds: number[]): Promise<PlantRef[]> {
  return q<PlantRef>(
    `SELECT p.plant_id AS "plantId", p.name, c.name AS client, p.client_id AS "clientId"
       FROM plant p LEFT JOIN client c ON c.client_id = p.client_id
      WHERE p.plant_id = ANY($1::int[]) ORDER BY c.name NULLS LAST, p.name`, [plantIds]);
}

/**
 * Every day from `from` to `to` (YYYY-MM-DD, to ≤ today) for each plant, in plant then date order.
 * Whole bill months are read and settled, then cut to the range, so a day's figures don't depend on the range.
 */
export async function loadPlantDays(q: Query, plants: PlantRef[], from: string, to: string): Promise<PlantDay[]> {
  if (!plants.length || from > to) return [];
  const today = istToday();
  const ids = plants.map((p) => p.plantId);
  const months: string[] = [];
  for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = addMonths(m, 1)) months.push(m);
  const readFrom = `${months[0]}-01`;
  const readTo = (() => { const e = lastDay(months[months.length - 1]!); return e > today ? today : e; })();

  // the meter, per plant and hour: one statement for all plants. Hourly is exact here: UPSLDC periods are whole
  // hours, so every block of an hour falls in the same period and ToD slot (an hour's kWh is kept in its first block).
  const meterRows = await q<{ plant_id: number; h: string; kwh: number }>(`
    SELECT plant_id, to_char(date_trunc('hour', t), 'YYYY-MM-DD HH24') AS h, sum(kwh_delta)::float8 AS kwh
      FROM (SELECT plant_id, kwh_delta, (meter_timestamp AT TIME ZONE 'Asia/Kolkata') - $4::interval AS t
              FROM plant_processed_meter_data
             WHERE plant_id = ANY($1::int[]) AND date BETWEEN $2::date - 1 AND $3::date + 1) m
     WHERE t >= $2::date AND t < $3::date + 1
     GROUP BY plant_id, date_trunc('hour', t)`, [ids, readFrom, readTo, meterShift()]);
  const meter = new Map<number, Map<string, Map<string, number[]>>>();   // plant → month → date → blocks
  for (const r of meterRows) {
    const d = r.h.slice(0, 10), hour = Number(r.h.slice(11, 13));
    if (!(hour >= 0 && hour < 24)) continue;
    const byMonth = meter.get(r.plant_id) ?? new Map<string, Map<string, number[]>>();
    meter.set(r.plant_id, byMonth);
    const ym = d.slice(0, 7);
    const byDay = byMonth.get(ym) ?? new Map<string, number[]>();
    byMonth.set(ym, byDay);
    const b = byDay.get(d) ?? new Array<number>(96).fill(0);
    byDay.set(d, b);
    b[hour * 4]! += r.kwh || 0;
  }

  // the OA months' UPSLDC accounts: one statement for all plants
  const accounts = new Map<string, EnergyAccountRow[]>();   // `${plant}|${oa}`
  if (await tableExists(q, 'upsldc_energy_account')) {
    const oaMonths = months.map((m) => addMonths(m, -1));
    const rows = await q<EnergyAccountRow & { plant_id: number; ym: string }>(`
      SELECT plant_id, to_char(make_date(year, month, 1), 'YYYY-MM') AS ym, time_period, inter_state_schedule_mwh,
             intra_state_share_mwh, total_share_mwh, total_share_after_losses_mwh, report_version
        FROM upsldc_energy_account
       WHERE plant_id = ANY($1::int[]) AND to_char(make_date(year, month, 1), 'YYYY-MM') = ANY($2::text[])
       ORDER BY plant_id, year, month, row_no`, [ids, oaMonths]);
    for (const r of rows) {
      const k = `${r.plant_id}|${r.ym}`;
      const a = accounts.get(k) ?? [];
      a.push(r);
      accounts.set(k, a);
    }
  }

  const out: PlantDay[] = [];
  for (const p of plants) {
    const withAccount = months.filter((m) => accounts.has(`${p.plantId}|${addMonths(m, -1)}`));
    const windows = withAccount.length ? await billWindows(q, p.plantId, withAccount.map((month) => ({ month,
      oaPeriods: accounts.get(`${p.plantId}|${addMonths(month, -1)}`)!.map((r) => r.time_period) }))) : null;
    for (const month of months) {
      const oaMonth = addMonths(month, -1);
      const byDay = meter.get(p.plantId)?.get(month) ?? new Map<string, number[]>();
      const running = lastDay(month) >= today;
      const lastRead = [...byDay.keys()].sort().pop() ?? null;
      const throughDay = running ? lastRead : lastDay(month);
      const account = accounts.get(`${p.plantId}|${oaMonth}`);
      const zero = new Array<number>(96).fill(0);   // only the grouping is needed here: settleDays nets each day's meter
      const s = account ? windowSettlement(todSettlement({ rows: account, demandByBlock: zero, tariff: [] }),
        { windows: windows!.get(month)!.windows, demandByBlock: zero }) : null;
      const status: DayStatus = !account ? 'no-account' : running ? 'provisional' : 'settled';
      for (const d of settleDays({ month, meter: byDay, periods: s?.periods ?? null, throughDay, windows: s?.slots.every((x) => x.blocks) ? s.slots : undefined })) {
        if (d.date >= from && d.date <= to) out.push({ ...d, plantId: p.plantId, bill: month, oaMonth, status });
      }
    }
  }
  return out;
}

/** Plant ids from "7,4,12" (or repeated values), at most 200, no duplicates. */
export function parsePlantIds(v: unknown): number[] {
  const parts = (Array.isArray(v) ? v : [v]).flatMap((x) => (typeof x === 'string' ? x.split(',') : []));
  return [...new Set(parts.map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 200);
}

/** The range asked for, clamped: to ≤ today, from ≤ to, at most MAX_RANGE_DAYS; defaults to this month so far. */
export function dataRange(fromIn: unknown, toIn: unknown, today: string): { from: string; to: string; clamped: boolean } {
  const ymd = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) ? v : null);
  let to = ymd(toIn) ?? today;
  let clamped = false;
  if (to > today) { to = today; clamped = true; }
  let from = ymd(fromIn) ?? `${to.slice(0, 7)}-01`;
  if (from > to) { from = to; clamped = true; }
  const earliest = new Date(Date.parse(`${to}T00:00:00Z`) - (MAX_RANGE_DAYS - 1) * 86_400_000).toISOString().slice(0, 10);
  if (from < earliest) { from = earliest; clamped = true; }
  return { from, to, clamped };
}
