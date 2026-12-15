import 'server-only';
import type { Query } from '../db';
import { addMonths } from '../bill-month';
import { blockRows, type BlockDays, type BlockRow } from '../block-rows';
import { windowSettlement } from '../oa-buckets';
import { powerFactor, todSettlement, type SettlementSlot } from '../settled';
import { addDays, istToday } from '../time';
import { buyRows } from './exchange';
import { tableExists } from './exists';
import type { DayStatus, PlantRef } from './plant-days';
import { billWindows, blockNames, meterByBlock, plantState, tariffSlotsFor, type BillWindows } from './settlement';
import { meterShift } from './today';
import type { EnergyAccountRow } from './upsldc';

// The Overview's two downloads for several plants, by bill (consumption month M, OA month M − 1):
//   ToD settlement    one row per ToD window per bill, settled as the ToD settlement page settles it
//   15-minute blocks  the OA month's IEX and solar beside the consumption month's metered kWh, not settled
// Both take the same windows, so the blocks of a window add up to its consumption.

/** The bills (consumption months, 'YYYY-MM') a date range touches. */
export function billMonths(from: string, to: string): string[] {
  const out: string[] = [];
  for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = addMonths(m, 1)) out.push(m);
  return out;
}

/** Plants × bills whose 15-minute sheets fit one workbook: about 3,000 rows each, built in memory. */
export const MAX_BLOCK_MONTHS = 48;

export interface TodRow {
  plantId: number; bill: string; oaMonth: string; status: DayStatus;
  /** null: no windows known for the plant, so the whole day is one row */
  windowsFrom: BillWindows['from'] | null; daysWithMeter: number;
  slot: SettlementSlot;
}

async function accountsByMonth(q: Query, plantId: number, oaMonths: string[]): Promise<Map<string, EnergyAccountRow[]>> {
  const out = new Map<string, EnergyAccountRow[]>();
  if (!(await tableExists(q, 'upsldc_energy_account'))) return out;
  const rows = await q<EnergyAccountRow & { ym: string }>(`
    SELECT to_char(make_date(year, month, 1), 'YYYY-MM') AS ym, time_period, inter_state_schedule_mwh, intra_state_share_mwh,
           total_share_mwh, total_share_after_losses_mwh, report_version
      FROM upsldc_energy_account
     WHERE plant_id = $1 AND to_char(make_date(year, month, 1), 'YYYY-MM') = ANY($2::text[])
     ORDER BY year, month, row_no`, [plantId, oaMonths]);
  for (const r of rows) out.set(r.ym, [...(out.get(r.ym) ?? []), r]);
  return out;
}

/** One plant's ToD windows for each bill, settled; windows in the order the bill lists them. */
export async function loadPlantTod(q: Query, plant: PlantRef, bills: string[]): Promise<TodRow[]> {
  if (!bills.length) return [];
  const id = plant.plantId;
  const today = istToday();
  const lastEnd = addDays(`${addMonths(bills[bills.length - 1]!, 1)}-01`, -1);
  const accounts = await accountsByMonth(q, id, bills.map((b) => addMonths(b, -1)));
  const [meter, state, windows] = await Promise.all([
    meterByBlock(q, id, `${bills[0]}-01`, lastEnd > today ? today : lastEnd),
    plantState(q, id),
    billWindows(q, id, bills.map((month) => ({ month, oaPeriods: (accounts.get(addMonths(month, -1)) ?? []).map((r) => r.time_period) }))),
  ]);
  // the tariff only names windows that don't come with a name (a read bill's do)
  const unnamed = bills.filter((b) => windows.get(b)!.windows.some((w) => !w.name));
  const tariffs = await tariffSlotsFor(q, id, unnamed.map((b) => addMonths(b, 1)));

  const out: TodRow[] = [];
  for (const bill of bills) {
    const oaMonth = addMonths(bill, -1);
    const account = accounts.get(oaMonth);
    const mm = meter.get(bill);
    const demandByBlock = mm?.demandByBlock ?? new Array<number>(96).fill(0);
    const win = windows.get(bill)!;
    const tariff = tariffs.get(addMonths(bill, 1))?.tariff ?? [];
    const base = todSettlement({ rows: account ?? [], demandByBlock, tariff, pf: powerFactor(state, oaMonth) });
    // no bill, account or state default to take windows from: the whole day is one row
    const s = windowSettlement(base, { windows: win.windows.length ? win.windows : [{ tod: 1, hours: '00 to 24', name: null }],
      demandByBlock, nameOfBlock: win.windows.length ? blockNames(tariff) : undefined });
    const running = addDays(`${addMonths(bill, 1)}-01`, -1) >= today;
    const status: DayStatus = !account ? 'no-account' : running ? 'provisional' : 'settled';
    for (const slot of s.slots) out.push({ plantId: id, bill, oaMonth, status, windowsFrom: win.windows.length ? win.from : null, daysWithMeter: mm?.withData ?? 0, slot });
  }
  return out;
}

/**
 * One plant's 15-minute rows for each bill. IEX is the cleared buy quantity before any loss (UPSLDC's A is this less
 * the CTU loss); solar is the mapped generators' meters × the plant's share, also before losses.
 */
export async function loadPlantBlocks(q: Query, plant: PlantRef, bills: string[]): Promise<{ bill: string; rows: BlockRow[] }[]> {
  if (!bills.length) return [];
  const id = plant.plantId;
  const today = istToday();
  const from = `${addMonths(bills[0]!, -1)}-01`;
  const end = addDays(`${addMonths(bills[bills.length - 1]!, 1)}-01`, -1);
  const to = end > today ? today : end;

  const tod = await loadPlantTod(q, plant, bills);
  const maps = await q<{ id: number; r: number }>(
    'SELECT source_plant_id AS id, s_t_ratio::float8 AS r FROM plant_gen_con_mapping WHERE target_plant_id = $1 AND is_active', [id]);
  const ratio = new Map(maps.map((m) => [m.id, m.r || 0]));
  const readings = await q<{ plant_id: number; d: string; block: number; kwh: number }>(`
    WITH m AS (
      SELECT plant_id, kwh_delta, (meter_timestamp AT TIME ZONE 'Asia/Kolkata') - $4::interval AS t
        FROM plant_processed_meter_data
       WHERE plant_id = ANY($1::int[]) AND date BETWEEN $2::date - 1 AND $3::date + 1)
    SELECT plant_id, t::date::text AS d, (extract(hour FROM t) * 4 + floor(extract(minute FROM t) / 15) + 1)::int AS block,
           sum(kwh_delta)::float8 AS kwh
      FROM m WHERE t::date BETWEEN $2::date AND $3::date GROUP BY 1, 2, 3`, [[id, ...ratio.keys()], from, to, meterShift()]);
  const trades = await q<{ d: string; block: number; kwh: number }>(`
    SELECT date::text AS d, block_no AS block, sum(cleared)::float8 AS kwh
      FROM ${buyRows('b.plant_id = $1 AND b.date BETWEEN $2::date AND $3::date')} t GROUP BY 1, 2`, [id, from, to]);

  const iex: BlockDays = new Map(), solar: BlockDays = new Map(), meter: BlockDays = new Map();
  const add = (m: BlockDays, d: string, block: number, kwh: number) => {
    if (!(block >= 1 && block <= 96)) return;
    let a = m.get(d);
    if (!a) { a = new Array<number | null>(96).fill(null); m.set(d, a); }
    a[block - 1] = (a[block - 1] ?? 0) + (kwh || 0);
  };
  for (const r of readings) {
    if (r.plant_id === id) add(meter, r.d, r.block, r.kwh);
    else add(solar, r.d, r.block, r.kwh * (ratio.get(r.plant_id) ?? 0));
  }
  for (const r of trades) add(iex, r.d, r.block, r.kwh);
  return bills.map((bill) => ({ bill, rows: blockRows({ bill, iex, solar, meter, today, windows: tod.filter((t) => t.bill === bill).map((t) => t.slot) }) }));
}
