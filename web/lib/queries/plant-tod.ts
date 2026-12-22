import 'server-only';
import type { Query } from '../db';
import { addMonths } from '../bill-month';
import { blockLines, type BlockDays, type BlockLine } from '../block-rows';
import { windowSettlement } from '../oa-buckets';
import { powerFactor, todSettlement, type SettlementSlot } from '../settled';
import { addDays, currentBlock, istToday } from '../time';
import { buyRows } from './exchange';
import { tableExists } from './exists';
import type { DayStatus, PlantRef } from './plant-days';
import { billWindows, blockNames, meterByBlock, plantState, tariffSlotsFor, type BillWindows } from './settlement';
import { meterShift } from './today';
import type { EnergyAccountRow } from './upsldc';
import { OA_SOLAR_LINK } from './solar-links';

// Data for the Consumption and settlement download (lib/plant-export.ts):
//   loadPlantTod     one row per ToD window per bill (consumption month M, OA month M − 1), settled as the ToD
//                    settlement page settles it
//   loadPlantBlocks  15-minute consumption, IEX and solar at the same time, with grid per block
// Both take the same bill windows, so a ToD name means the same blocks in both.

/** The bills (consumption months, 'YYYY-MM') a date range touches. */
export function billMonths(from: string, to: string): string[] {
  const out: string[] = [];
  for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = addMonths(m, 1)) out.push(m);
  return out;
}

/** Plant-days of 15-minute lines one workbook can hold: 96 rows each, below an Excel sheet's 10,48,576 rows (the rows
 *  are written as they're generated, lib/xlsx-stream.ts, so memory isn't the limit). About 30 plants for a year. */
export const MAX_BLOCK_DAYS = 10_900;

/** Days from `from` to `to`, both counted (YYYY-MM-DD). */
export const rangeDays = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;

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

export interface SolarSource {
  id: number; name: string;
  /** the plants it feeds and each one's share of its generation */
  feeds: { plantId: number; name: string; ratio: number }[];
}

/** The open-access solar plants that feed any of `plantIds`, by name, each with every plant it feeds. */
export async function solarSources(q: Query, plantIds: number[]): Promise<SolarSource[]> {
  if (!plantIds.length) return [];
  const rows = await q<{ id: number; name: string | null; plant_id: number; plant: string | null; r: number }>(`
    SELECT m.source_plant_id AS id, s.name, m.target_plant_id AS plant_id, t.name AS plant, m.s_t_ratio::float8 AS r
      FROM plant_gen_con_mapping m
      LEFT JOIN plant s ON s.plant_id = m.source_plant_id
      LEFT JOIN plant t ON t.plant_id = m.target_plant_id
     WHERE ${OA_SOLAR_LINK}
       AND m.source_plant_id IN (
             SELECT source_plant_id FROM plant_gen_con_mapping WHERE is_active AND target_plant_id = ANY($1::int[]))
     ORDER BY s.name, t.name`, [plantIds]);
  const out = new Map<number, SolarSource>();
  for (const r of rows) {
    const src = out.get(r.id) ?? { id: r.id, name: r.name ?? `Solar plant ${r.id}`, feeds: [] };
    src.feeds.push({ plantId: r.plant_id, name: r.plant ?? `Plant ${r.plant_id}`, ratio: r.r || 0 });
    out.set(r.id, src);
  }
  return [...out.values()];
}

/**
 * One plant's 15-minute lines from `from` to `to`, up to the block now running: consumption from its meter, IEX
 * purchased (the cleared quantity, before open-access losses), and its share of each solar source in `sources` that feeds it (the
 * generator's meter × the plant's share). ToD names come from the plant's bill windows in `tod`.
 */
export async function loadPlantBlocks(q: Query, plant: PlantRef, from: string, to: string, sources: SolarSource[], tod: TodRow[]): Promise<BlockLine[]> {
  const id = plant.plantId;
  const mine = sources.flatMap((s) => s.feeds.filter((f) => f.plantId === id).map((f) => ({ id: s.id, ratio: f.ratio })));
  const readings = await q<{ plant_id: number; d: string; block: number; kwh: number }>(`
    WITH m AS (
      SELECT plant_id, kwh_delta, (meter_timestamp AT TIME ZONE 'Asia/Kolkata') - $4::interval AS t
        FROM plant_processed_meter_data
       WHERE plant_id = ANY($1::int[]) AND date BETWEEN $2::date - 1 AND $3::date + 1)
    SELECT plant_id, t::date::text AS d, (extract(hour FROM t) * 4 + floor(extract(minute FROM t) / 15) + 1)::int AS block,
           sum(kwh_delta)::float8 AS kwh
      FROM m WHERE t::date BETWEEN $2::date AND $3::date GROUP BY 1, 2, 3`, [[id, ...mine.map((m) => m.id)], from, to, meterShift()]);
  const trades = await q<{ d: string; block: number; kwh: number }>(`
    SELECT date::text AS d, block_no AS block, sum(cleared)::float8 AS kwh
      FROM ${buyRows('b.plant_id = $1 AND b.date BETWEEN $2::date AND $3::date')} t GROUP BY 1, 2`, [id, from, to]);

  const meter: BlockDays = new Map(), iex: BlockDays = new Map();
  const solar = new Map<number, BlockDays>(mine.map((m) => [m.id, new Map()]));
  const add = (m: BlockDays, d: string, block: number, kwh: number) => {
    if (!(block >= 1 && block <= 96)) return;
    let a = m.get(d);
    if (!a) { a = new Array<number | null>(96).fill(null); m.set(d, a); }
    a[block - 1] = (a[block - 1] ?? 0) + (kwh || 0);
  };
  const ratio = new Map(mine.map((m) => [m.id, m.ratio]));
  for (const r of readings) {
    if (r.plant_id === id) add(meter, r.d, r.block, r.kwh);
    else add(solar.get(r.plant_id)!, r.d, r.block, r.kwh * (ratio.get(r.plant_id) ?? 0));
  }
  for (const r of trades) add(iex, r.d, r.block, r.kwh);

  // block → ToD name, per bill month
  const names = new Map<string, Map<number, string>>();
  for (const t of tod) {
    if (t.plantId !== id || !t.slot.name) continue;
    const m = names.get(t.bill) ?? new Map<number, string>();
    for (const b of t.slot.blocks ?? []) m.set(b, t.slot.name);
    names.set(t.bill, m);
  }
  const now = new Date();
  return blockLines({ from, to, meter, iex, solar: mine.map((m) => solar.get(m.id)!), until: { date: istToday(now), block: currentBlock(now) },
    todOf: (d, b) => names.get(d.slice(0, 7))?.get(b) ?? null });
}
