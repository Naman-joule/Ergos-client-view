import 'server-only';
import { slotBlocks } from '../bill-savings';
import type { Query } from '../db';
import { priceBook, type PriceBook } from '../planning/price';
import { DATA_FROM, LANDED_FALLBACK_ID, PLANNED, PURCHASES_FROM, SKU_MODEL_ON, STATEMENTS_FROM, labelOf } from '../planning/plants';
import { buildPlant } from '../planning/baseline';
import { shiftMonth, monthDays } from '../planning/calendar';
import { fitLanded, MIN_STATEMENT_DAYS } from '../planning/landed';
import { productionModel, type ModelTest, type ProductionModel } from '../planning/production-model';
import { PlanError } from '../planning/rules';
import type { SeasonRow } from '../planning/plan';
import type { Landed, LimitEntry, MeterDay, MonthlyHistory, Plant, PlantInputs, ProductionRow, PurchaseLine, StatementDay, TodWindow } from '../planning/types';
import { addDays, istToday } from '../time';
import { buyRows } from './exchange';
import { tableExists } from './exists';
import { solarSources } from './plant-tod';
import { billWindows } from './settlement';
import { meterShift } from './today';

// Everything the month plans read. All of it as the signed-in user: RLS decides which plants and which planning rows exist.

interface Base { inputs: Omit<PlantInputs, 'history' | 'gridSheet'>; statement: StatementDay[]; purchases: PurchaseLine[] }
interface Entry<T> { at: number; key: string; value: Promise<T> }
const g = globalThis as unknown as { __ecvPlan?: Map<string, Entry<unknown>> };
const cache = (g.__ecvPlan ??= new Map());
const TTL = 10 * 60_000, KEEP = 60;
/** Meter data and models are the same for ten minutes at most, and only while `key` holds. Kept per user, as RLS may show two users different rows. */
function kept<T>(name: string, key: string, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(name) as Entry<T> | undefined;
  if (hit && hit.key === key && Date.now() - hit.at < TTL) return hit.value;
  const value = load();
  cache.delete(name);
  cache.set(name, { at: Date.now(), key, value });
  value.catch(() => { if (cache.get(name)?.value === value) cache.delete(name); });
  while (cache.size > KEEP) cache.delete(cache.keys().next().value!);
  return value;
}

export const planningReady = async (q: Query): Promise<boolean> => (await tableExists(q, 'planning_month')) && (await tableExists(q, 'iex_price_forecast'));

export interface PlannedPlant { id: number; label: string; name: string }
/** The planned factories this user can see. */
export async function plannedPlants(q: Query): Promise<PlannedPlant[]> {
  const rows = await q<{ id: number; name: string }>('SELECT plant_id AS id, name FROM plant WHERE plant_id = ANY($1::int[])', [PLANNED.map((p) => p.id)]);
  return PLANNED.flatMap((p) => { const r = rows.find((x) => x.id === p.id); return r ? [{ ...p, name: r.name }] : []; });
}

async function loadBase(q: Query, id: number, through: string): Promise<Base> {
  const [info] = await q<{ name: string; connected: number | null }>('SELECT name, connected_load::float8 AS connected FROM plant WHERE plant_id = $1', [id]);
  if (!info) throw new PlanError('You can’t see this factory.', 404);
  const sources = await solarSources(q, [id]);
  const share = new Map(sources.map((s) => [s.id, s.feeds.find((f) => f.plantId === id)?.ratio ?? 0]));
  if (share.size) {
    const seen = await q<{ id: number }>('SELECT plant_id AS id FROM plant WHERE plant_id = ANY($1::int[])', [[...share.keys()]]);
    if (seen.length !== share.size) throw new PlanError('Planning this factory needs access to its solar plants too.', 403);
  }
  const rows = await q<{ plant_id: number; d: string; v: Record<string, number | null> }>(`
    WITH m AS (
      SELECT plant_id, kwh_delta, (meter_timestamp AT TIME ZONE 'Asia/Kolkata') - $4::interval AS t
        FROM plant_processed_meter_data
       WHERE plant_id = ANY($1::int[]) AND date BETWEEN $2::date - 1 AND $3::date + 1),
    b AS (
      SELECT plant_id, t::date AS d, (extract(hour FROM t) * 4 + floor(extract(minute FROM t) / 15) + 1)::int AS block, sum(kwh_delta)::float8 AS kwh
        FROM m WHERE t::date BETWEEN $2::date AND $3::date GROUP BY 1, 2, 3)
    SELECT plant_id, d::text AS d, json_object_agg(block, kwh) AS v FROM b GROUP BY 1, 2`, [[id, ...share.keys()], DATA_FROM, through, meterShift()]);
  const days = new Map<string, MeterDay>();
  for (let d = DATA_FROM; d <= through; d = addDays(d, 1)) days.set(d, { date: d, demand: Array(96).fill(null), solar: share.size ? Array(96).fill(0) : null });
  for (const r of rows) {
    const day = days.get(r.d);
    if (!day) continue;
    for (const [b, kwh] of Object.entries(r.v)) {
      if (r.plant_id === id) day.demand[Number(b) - 1] = kwh ?? 0;
      else day.solar![Number(b) - 1]! += (kwh ?? 0) * share.get(r.plant_id)!;
    }
  }
  const bills = await q<{ month: string; pf: number | null; fppaPct: number | null; edPct: number | null; rebatePct: number | null; billableKva: number | null }>(`
    SELECT to_char(consumption_month, 'YYYY-MM') AS month, power_factor::float8 AS pf, fppa_pct::float8 AS "fppaPct", ed_pct::float8 AS "edPct", rebate_pct::float8 AS "rebatePct",
           billable_demand_kva::float8 AS "billableKva"
      FROM electricity_bill_reading WHERE plant_id = $1 ORDER BY consumption_month`, [id]);
  const billTod = await q<{ month: string; tod: string; slabPct: number | null; rate: number; kvah: number | null }>(`
    SELECT to_char(consumption_month, 'YYYY-MM') AS month, tod::text AS tod, slab_pct::float8 AS "slabPct", coalesce(rate, 0)::float8 AS rate, consumption_kvah::float8 AS kvah
      FROM electricity_bill_reading_tod WHERE plant_id = $1 ORDER BY consumption_month, tod`, [id]);
  const { statement, purchases } = await loadStatements(q, id);
  return { inputs: { id, label: labelOf(id)!, name: info.name, connectedMw: info.connected, days: [...days.values()], bills, billTod }, statement, purchases };
}

async function loadStatements(q: Query, id: number): Promise<{ statement: StatementDay[]; purchases: PurchaseLine[] }> {
  const statement = await q<StatementDay>(`
    SELECT o.trade_date::text AS date, o.volume_cleared_kwh::float8 AS "volumeKwh", o.css::float8 AS "cssRs",
           (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY (s->>'landed_iex_tariff')::float8 - (s->>'rate_mwh')::float8 / 1000)
              FROM jsonb_array_elements(o.raw_summary->'slots') s) AS adder
      FROM iex_tod_daily_obligation o WHERE o.plant_id = $1 AND o.trade_date >= $2::date ORDER BY 1`, [id, STATEMENTS_FROM]);
  if (!statement.some((s) => s.volumeKwh > 0)) return { statement, purchases: [] };
  const purchases = await q<PurchaseLine>(`SELECT date::text AS date, cleared::float8 AS cleared, kwh::float8 AS kwh FROM ${buyRows('b.plant_id = $1 AND b.date >= $2::date')} r ORDER BY date, block_no`, [id, PURCHASES_FROM]);
  return { statement, purchases };
}

/** The last full day the plans may read, and what marks new data for it. */
async function dataKey(q: Query, id: number): Promise<{ through: string; key: string }> {
  const through = addDays(istToday(), -1);
  // the factory's own meter and its solar plants': either can arrive a day late
  const [r] = await q<{ k: string }>(`
    SELECT concat_ws('|', (SELECT string_agg(concat(id, ':', at), ',' ORDER BY id) FROM (
                             SELECT p.id, (SELECT max(d.meter_timestamp) FROM plant_processed_meter_data d WHERE d.plant_id = p.id AND d.date BETWEEN $2::date - 7 AND $2::date) AS at
                               FROM (SELECT $1::int AS id UNION SELECT source_plant_id FROM plant_gen_con_mapping WHERE is_active AND target_plant_id = $1::int) p) x),
                          (SELECT concat(count(*), max(consumption_month)) FROM electricity_bill_reading WHERE plant_id = $1::int)) AS k`, [id, through]);
  return { through, key: `${through}|${r?.k ?? ''}` };
}

async function landedFor(q: Query, userId: number, id: number, base: Base): Promise<Landed> {
  const enough = (s: StatementDay[]) => s.filter((d) => d.volumeKwh > 0).length >= MIN_STATEMENT_DAYS;
  if (enough(base.statement)) return fitLanded(base.inputs.label, base.statement, base.purchases);
  if (id === LANDED_FALLBACK_ID) throw new PlanError(`${base.inputs.label} has too few IEX statements to work out the landed cost.`);
  const f = await kept(`${userId}:landed`, istToday(), () => loadStatements(q, LANDED_FALLBACK_ID));
  if (!enough(f.statement)) throw new PlanError(`${base.inputs.label} has too few IEX statements of its own, and ${labelOf(LANDED_FALLBACK_ID)}’s are not available to you.`);
  return fitLanded(labelOf(LANDED_FALLBACK_ID)!, f.statement, f.purchases);
}

/** Daily production: the ergOS tables, and the files uploaded here, which replace whole days. */
export async function loadProduction(q: Query, id: number): Promise<ProductionRow[]> {
  const old = !(await tableExists(q, 'meterial_production')) ? [] : await q<ProductionRow>(`
    SELECT p.date::text AS date, p.meterial_id AS sku, m.meterial_description AS name, p.default_uom AS uom, p.uom_no::float8 AS qty, p.default_unom_kg::float8 AS "unitKg", p.total_kg::float8 AS kg
      FROM meterial_production p JOIN meterial m USING (meterial_id) WHERE p.plant_id = $1 ORDER BY p.date, p.id`, [id]);
  const sent = await q<ProductionRow>(`
    SELECT p.date::text AS date, p.sku, coalesce(s.name, p.sku) AS name, p.uom, p.qty::float8 AS qty, s.unit_kg::float8 AS "unitKg", (p.qty * s.unit_kg)::float8 AS kg
      FROM planning_production p LEFT JOIN planning_sku s USING (plant_id, sku) WHERE p.plant_id = $1 ORDER BY p.date, p.sku`, [id]);
  if (!sent.length) return old;
  const days = new Set(sent.map((r) => r.date)), was = new Map(old.map((r) => [r.sku, r]));
  // an uploaded file may leave out the name and weight of a SKU ergOS already has
  const full = sent.map((r) => { const o = r.kg == null ? was.get(r.sku) : undefined; return o ? { ...r, name: r.name === r.sku ? o.name : r.name, unitKg: o.unitKg, kg: o.unitKg == null ? null : o.unitKg * r.qty } : r; });
  return [...old.filter((r) => !days.has(r.date)), ...full].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

export interface ModelRow { enabled: boolean; approved: boolean; test: ModelTest | null; reason: string | null; by: string | null; at: string }
export interface ModelState { model: ProductionModel | null; why: string | null; on: boolean; row: ModelRow | null; rows: number; from: string | null; to: string | null }

export interface PlantData { plant: Plant; inputs: PlantInputs; state: ModelState; through: string }
/** A factory ready to plan: its Normal month, shapes, rates and costs, and its SKU model where it has one. */
export async function loadPlantData(q: Query, userId: number, id: number): Promise<PlantData> {
  if (!labelOf(id)) throw new PlanError('This factory isn’t planned here.', 404);
  const [seen] = await q<{ id: number }>('SELECT plant_id AS id FROM plant WHERE plant_id = $1', [id]);      // before anything kept in memory is used
  if (!seen) throw new PlanError('You can’t see this factory.', 404);
  const { through, key } = await dataKey(q, id);
  const base = await kept(`${userId}:${id}:base`, key, () => loadBase(q, id, through));
  const [hist] = await q<MonthlyHistory>('SELECT filename, unit, rows FROM planning_history WHERE plant_id = $1', [id]);
  const gridSheet = await q<{ month: string; kvah: number }>(`SELECT to_char(month, 'YYYY-MM') AS month, grid_kvah::float8 AS kvah FROM planning_grid_bill WHERE plant_id = $1 ORDER BY month`, [id]);
  const inputs: PlantInputs = { ...base.inputs, history: hist ?? null, gridSheet };
  const plant = buildPlant(inputs, await landedFor(q, userId, id, base));

  const [mark] = await q<{ k: string; n: number }>('SELECT concat(count(*), \'|\', max(upload_id)) AS k, count(*)::int AS n FROM planning_production WHERE plant_id = $1', [id]);
  const fit = await kept(`${userId}:${id}:model`, `${key}|${mark!.k}`, async () => {
    const rows = await loadProduction(q, id), span = { rows: rows.length, from: rows[0]?.date ?? null, to: rows.at(-1)?.date ?? null };
    try { return { ...span, model: productionModel(rows, base.inputs.days, base.inputs.billTod), why: null }; } catch (e) { return { ...span, model: null, why: (e as Error).message }; }
  });
  const [row] = await q<ModelRow>(`SELECT enabled, approved, test, reason, updated_by_name AS by, to_char(updated_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY, HH24:MI') AS at FROM planning_model WHERE plant_id = $1`, [id]);
  // switched on by someone: it stays on while every test month passes, or where they accepted a month that doesn't
  const on = !!fit.model && (row ? row.enabled && (row.approved || fit.model.test.passes) : SKU_MODEL_ON.includes(id));
  return { plant, inputs, state: { ...fit, on, row: row ?? null }, through };
}

/** The ToD hours of the bill for `month`. */
export async function loadWindows(q: Query, id: number, month: string): Promise<TodWindow[]> {
  const w = (await billWindows(q, id, [{ month, oaPeriods: [] }])).get(month);
  return (w?.windows ?? []).flatMap((x) => slotBlocks(x.hours).map((block) => ({ block, tod: String(x.tod), hours: x.hours, name: x.name ?? '' }))).sort((a, b) => a.block - b.block);
}

/** The month's price forecast, with its error over the forecasts since the start of last month. */
export async function loadPrices(q: Query, month: string): Promise<PriceBook> {
  const today = istToday(), from = `${shiftMonth(today.slice(0, 7), -1)}-01`, days = monthDays(month), first = days[0]!, last = days.at(-1)!;
  const forecast = await q<{ date: string; block: number; price: number; model: string | null }>(`
    SELECT date::text AS date, block, predicted_mcp_rs_per_mwh::float8 AS price, model_name AS model FROM iex_price_forecast
     WHERE lower(market_type) = 'dam' AND block BETWEEN 1 AND 96 AND (date BETWEEN $1::date AND $2::date OR date BETWEEN $3::date AND $4::date) ORDER BY date, block`, [from, addDays(today, -1), first, last]);
  const actual = await q<{ date: string; block: number; price: number }>(`
    SELECT date::text AS date, row_number() OVER (PARTITION BY date ORDER BY id)::int AS block, mcp_rs_per_mwh::float8 AS price
      FROM day_ahead_market_snapshot WHERE date BETWEEN $1::date AND $2::date`, [from, addDays(today, -1)]);
  return priceBook(forecast, actual, days);
}

export async function loadLimit(q: Query, id: number): Promise<LimitEntry | undefined> {
  const [r] = await q<LimitEntry>('SELECT noc_mw::float8 AS noc_mw, contract_kva::float8 AS contract_kva, noc_valid_to::text AS noc_valid_to FROM planning_limit WHERE plant_id = $1', [id]);
  return r;
}
export async function loadSeason(q: Query, id: number, year: string): Promise<SeasonRow> {
  const [r] = await q<{ choices: SeasonRow }>('SELECT choices FROM planning_season WHERE plant_id = $1 AND year = $2', [id, Number(year)]);
  return r?.choices ?? {};
}
