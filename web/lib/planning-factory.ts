import 'server-only';
import type { SessionUser } from './auth';
import { withUser, withUserWrite, type Query } from './db';
import { AVG_MONTH_DAYS } from './planning/calendar';
import { readMonthly, readProduction, type ProductionFile } from './planning/history-file';
import { labelOf, PLANNED } from './planning/plants';
import { trustedDays, type ModelTest } from './planning/production-model';
import { cleanLimits, cleanReason, cleanSeason, PlanError } from './planning/rules';
import { MAX_FILE_BYTES, readSheets, textOf } from './planning/sheet-file';
import { type LimitEntry, MIN_TEST_MONTHS, WAPE_GATE, type SeasonChoice } from './planning/types';
import { historyTemplate } from './planning/xlsx';
import { loadLimit, loadPlantData, loadProduction, type ModelState } from './queries/planning';
import { productionDetail, productionSummary, type ProductionDetail, type ProductionSummary } from './planning/production-view';
import { tableExists } from './queries/exists';
import { addDays, istToday } from './time';

// What belongs to a factory rather than to one month: its seasonality, limits, monthly history and production history.

export const log = (q: Query, user: SessionUser, id: number, month: string | null, action: string, reason: string | null = null, hash: string | null = null) =>
  q('INSERT INTO planning_log (plant_id, month, by_id, by_name, action, reason, hash) VALUES ($1, $2::date, app_user_id(), $3, $4, $5, $6)',
    [id, month && `${month}-01`, user.name.slice(0, 255), action.slice(0, 200), reason?.slice(0, 300) ?? null, hash]);
const keepFile = async (q: Query, user: SessionUser, id: number, kind: 'production' | 'history', file: { name: string; data: Uint8Array }, summary: unknown): Promise<number> =>
  (await q<{ id: number }>('INSERT INTO planning_upload (plant_id, kind, filename, content, summary, by_id, by_name) VALUES ($1, $2, $3, $4, $5, app_user_id(), $6) RETURNING id',
    [id, kind, file.name, Buffer.from(file.data), JSON.stringify(summary), user.name]))[0]!.id;
/** Before a write: the factory is planned here and this user can see it. */
async function mustSee(q: Query, id: number): Promise<string> {
  const label = labelOf(id), [seen] = await q('SELECT 1 FROM plant WHERE plant_id = $1', [id]);
  if (!label || !seen) throw new PlanError('You can’t see this factory.', 404);
  return label;
}

export interface SeasonPlant {
  id: number; label: string; name: string; normalMwh: number; normalSource: string; hints: Record<string, number>; hintSource: string;
  history: { filename: string; unit: string } | null; choices: Record<string, SeasonChoice>; savedAt: string | null; savedBy: string | null;
}
export function seasonPlant(user: SessionUser, id: number, year: number): Promise<SeasonPlant> {
  return withUser(user.id, async (q) => {
    const { plant: p, inputs } = await loadPlantData(q, user.id, id);
    const [s] = await q<{ choices: Record<string, SeasonChoice>; at: string; by: string | null }>('SELECT choices, updated_at::text AS at, updated_by_name AS by FROM planning_season WHERE plant_id = $1 AND year = $2', [id, year]);
    return { id, label: p.label, name: p.name, normalMwh: p.normalKwh / 1000, normalSource: p.normalSource, hintSource: p.hintSource,
      hints: Object.fromEntries(Object.entries(p.hints).map(([m, v]) => [m.padStart(2, '0'), v])),
      history: inputs.history && { filename: inputs.history.filename, unit: inputs.history.unit }, choices: s?.choices ?? {}, savedAt: s?.at ?? null, savedBy: s?.by ?? null };
  });
}

/** Saves the factories that changed, all or none. `was`: when each was last saved as the page saw it. */
export function saveSeason(user: SessionUser, body: Record<string, unknown>): Promise<Record<string, string>> {
  const year = Number(body.year), plants = body.plants;
  if (!Number.isInteger(year) || year < 2026 || year > 2035) throw new PlanError('Pick a year.');
  if (!Array.isArray(plants) || !plants.length || plants.length > PLANNED.length) throw new PlanError('Nothing to save.');
  return withUserWrite(user.id, async (q) => {
    const out: Record<string, string> = {};
    for (const p of plants as Record<string, unknown>[]) {
      const id = Number(p?.id), choices = cleanSeason(p?.choices), label = await mustSee(q, id), was = typeof p.was === 'string' ? p.was : null;
      const [r] = was === null
        ? await q<{ at: string }>('INSERT INTO planning_season (plant_id, year, choices, updated_by, updated_by_name) VALUES ($1, $2, $3, app_user_id(), $4) ON CONFLICT DO NOTHING RETURNING updated_at::text AS at', [id, year, JSON.stringify(choices), user.name])
        : await q<{ at: string }>(`UPDATE planning_season SET choices = $3, updated_at = clock_timestamp(), updated_by = app_user_id(), updated_by_name = $4 WHERE plant_id = $1 AND year = $2 AND updated_at::text = $5 RETURNING updated_at::text AS at`, [id, year, JSON.stringify(choices), user.name, was]);
      if (!r) throw new PlanError(`Someone else changed ${label}’s seasonality while you were working on it. Reload the page to see their version.`, 409);
      await log(q, user, id, null, `Seasonality for ${year} saved`);
      out[id] = r.at;
    }
    return out;
  });
}

export function saveLimits(user: SessionUser, id: number, body: Record<string, unknown>): Promise<LimitEntry> {
  const v = cleanLimits(body.limits);
  return withUserWrite(user.id, async (q) => {
    await mustSee(q, id);
    const old = await loadLimit(q, id), say = (l: LimitEntry | undefined) => `NOC ${l?.noc_mw ?? 'none'} MW to ${l?.noc_valid_to ?? 'no date'}, contract demand ${l?.contract_kva ?? 'none'} kVA`;
    await q(`INSERT INTO planning_limit (plant_id, noc_mw, noc_valid_to, contract_kva, updated_by, updated_by_name) VALUES ($1, $2, $3, $4, app_user_id(), $5)
      ON CONFLICT (plant_id) DO UPDATE SET noc_mw = excluded.noc_mw, noc_valid_to = excluded.noc_valid_to, contract_kva = excluded.contract_kva, updated_at = now(), updated_by = excluded.updated_by, updated_by_name = excluded.updated_by_name`,
    [id, v.noc_mw, v.noc_valid_to, v.contract_kva, user.name]);
    const now = await loadLimit(q, id);
    if (say(old) !== say(now)) await log(q, user, id, null, 'Limits changed', `${say(old)} → ${say(now)}`);
    return now!;
  });
}

export async function saveHistory(user: SessionUser, id: number, unit: unknown, file: { name: string; data: Uint8Array }): Promise<{ month: string; value: number }[]> {
  const u = (['MWh', 'kWh', 't'] as const).find((x) => x === unit);
  if (!u) throw new PlanError('Pick the unit of the values.');
  const rows = readMonthly(await readSheets(file.data, file.name));
  await withUserWrite(user.id, async (q) => {
    await mustSee(q, id);
    await keepFile(q, user, id, 'history', file, { unit: u, months: rows.length });
    await q(`INSERT INTO planning_history (plant_id, filename, unit, rows, updated_by, updated_by_name) VALUES ($1, $2, $3, $4, app_user_id(), $5)
      ON CONFLICT (plant_id) DO UPDATE SET filename = excluded.filename, unit = excluded.unit, rows = excluded.rows, updated_at = now(), updated_by = excluded.updated_by, updated_by_name = excluded.updated_by_name`,
    [id, file.name, u, JSON.stringify(rows), user.name]);
    await log(q, user, id, null, 'Monthly history uploaded', `${file.name}, ${rows.length} months`);
  });
  return rows;
}
export function clearHistory(user: SessionUser, id: number): Promise<void> {
  return withUserWrite(user.id, async (q) => {
    await mustSee(q, id);
    const gone = await q('DELETE FROM planning_history WHERE plant_id = $1 RETURNING plant_id', [id]);
    if (!gone.length) throw new PlanError('There is no uploaded history to remove.', 409);
    await log(q, user, id, null, 'Monthly history removed');
  });
}

export interface ProductionState {
  id: number; label: string; name: string; rows: number; from: string | null; to: string | null; on: boolean; canSwitch: boolean; why: string | null;
  test: ModelTest | null; trainDays: number | null; decided: { enabled: boolean; approved: boolean; reason: string | null; by: string | null; at: string } | null;
  uploads: { id: number; filename: string; at: string; by: string; summary: { days?: number; from?: string; to?: string; tonnes?: number } }[];
  /** for the readiness table: production days, trusted meter days with production, the link to the meter */
  summary: ProductionSummary;
}
const view = async (q: Query, id: number, name: string, s: ModelState, summary: ProductionSummary): Promise<ProductionState> => ({ summary,
  id, label: labelOf(id)!, name, rows: s.rows, from: s.from, to: s.to, on: s.on, why: s.why, test: s.model?.test ?? null, trainDays: s.model?.trainDays ?? null,
  canSwitch: !!s.model && s.model.test.months.length >= MIN_TEST_MONTHS, decided: s.row && { enabled: s.row.enabled, approved: s.row.approved, reason: s.row.reason, by: s.row.by, at: s.row.at },
  uploads: await q(`SELECT id, filename, to_char(at AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY, HH24:MI') AS at, by_name AS by, summary FROM planning_upload WHERE plant_id = $1 AND kind = 'production' ORDER BY id DESC LIMIT 5`, [id]),
});
export const productionState = (user: SessionUser, id: number): Promise<ProductionState> =>
  withUser(user.id, async (q) => { const d = await loadPlantData(q, user.id, id); return view(q, id, d.plant.name, d.state, productionSummary(await loadProduction(q, id), d.inputs.days, d.inputs.billTod)); });
/** The Production page's Overview and SKUs: tonnes by family, production against the meter, every SKU. */
export const productionOverview = (user: SessionUser, id: number): Promise<ProductionDetail> =>
  withUser(user.id, async (q) => { const d = await loadPlantData(q, user.id, id); return productionDetail(await loadProduction(q, id), d.inputs.days, d.inputs.billTod); });

const setModel = (q: Query, user: SessionUser, id: number, enabled: boolean, approved: boolean, reason: string | null, test: ModelTest | null) =>
  q(`INSERT INTO planning_model (plant_id, enabled, approved, reason, test, updated_by, updated_by_name) VALUES ($1, $2, $3, $4, $5, app_user_id(), $6)
     ON CONFLICT (plant_id) DO UPDATE SET enabled = excluded.enabled, approved = excluded.approved, reason = excluded.reason, test = excluded.test, updated_at = now(), updated_by = excluded.updated_by, updated_by_name = excluded.updated_by_name`,
  [id, enabled, approved, reason, test && JSON.stringify(test), user.name]);

/** Lets SKU quantities set a factory's level, or stops it. A test month above the limit needs a reason from the person switching it on. */
export async function switchModel(user: SessionUser, id: number, body: Record<string, unknown>): Promise<void> {
  if (typeof body.enabled !== 'boolean') throw new PlanError('Say whether to switch it on or off.');
  const reason = cleanReason(body.reason), { state } = await withUser(user.id, (q) => loadPlantData(q, user.id, id)), test = state.model?.test ?? null;
  if (body.enabled) {
    if (!test) throw new PlanError(`It can’t be switched on: ${state.why ?? 'there is no production history'}.`);
    if (test.months.length < MIN_TEST_MONTHS) throw new PlanError(`It can’t be switched on yet: ${test.why}.`);
    if (!test.passes && !reason) throw new PlanError(`A test month is above ${WAPE_GATE * 100}%. Give the reason you accept it.`);
  }
  await withUserWrite(user.id, async (q) => {
    const label = await mustSee(q, id), over = !!body.enabled && !test!.passes;
    await setModel(q, user, id, body.enabled as boolean, over, reason || null, test);
    const worst = test && test.months.length ? ` Worst month ${(Math.max(...test.months.map((m) => m.wape)) * 100).toFixed(1)}%.` : '';
    await log(q, user, id, null, body.enabled ? `SKU plan switched on for ${label}${over ? ', test error accepted' : ''}` : `SKU plan switched off for ${label}`, `${reason}${worst}`.trim() || null);
  });
}

/** Reads a factory's production file. With `apply` it is kept, and each day in it replaces that day's production. */
export async function productionFile(user: SessionUser, id: number, file: { name: string; data: Uint8Array }, apply: boolean): Promise<Omit<ProductionFile, 'rows' | 'skus'> & { skus: number; replaces: number }> {
  const label = labelOf(id), sheets = await readSheets(file.data, file.name);
  const title = sheets.find((s) => s.name.trim().toLowerCase() === 'start here')?.rows.slice(0, 3).flat().map(textOf).find((t) => /: daily production history$/i.test(t));
  const { known, had } = await withUser(user.id, async (q) => {
    await mustSee(q, id);
    const known = new Map<string, { uom: string }>();
    if (await tableExists(q, 'meterial_production')) for (const r of await q<{ sku: string; uom: string }>('SELECT DISTINCT ON (meterial_id) meterial_id AS sku, default_uom AS uom FROM meterial_production WHERE plant_id = $1 ORDER BY meterial_id, date DESC', [id])) known.set(r.sku.toUpperCase(), r);
    for (const r of await q<{ sku: string; uom: string }>('SELECT sku, uom FROM planning_sku WHERE plant_id = $1', [id])) known.set(r.sku, r);
    const had = new Set((await q<{ d: string }>('SELECT DISTINCT date::text AS d FROM planning_production WHERE plant_id = $1', [id])).map((r) => r.d));
    return { known, had };
  });
  const { rows, skus, ...f } = readProduction(sheets, { today: istToday(), known });
  if (title && !title.toLowerCase().includes(` ${label!.toLowerCase()}:`)) { f.errors.unshift(`This file says “${title.slice(0, 60)}”, but you picked ${label}.`); f.errorCount++; }
  const out = { ...f, skus: new Set(rows.map((r) => r.sku)).size, replaces: new Set(rows.filter((r) => had.has(r.date)).map((r) => r.date)).size };
  if (!apply) return out;
  if (f.errorCount) throw new PlanError(`Fix the file first: ${f.errors[0]}`);
  await withUserWrite(user.id, async (q) => {
    const up = await keepFile(q, user, id, 'production', file, { days: f.days, from: f.from, to: f.to, tonnes: f.tonnes, skus: out.skus, answers: f.answers });
    const dates = [...new Set(rows.map((r) => r.date))];
    for (const s of skus) await q(`INSERT INTO planning_sku (plant_id, sku, name, uom, unit_kg, upload_id) VALUES ($1, $2, $3, $4, $5, $6)
      ON CONFLICT (plant_id, sku) DO UPDATE SET name = CASE WHEN excluded.name = excluded.sku THEN planning_sku.name ELSE excluded.name END, uom = excluded.uom, unit_kg = coalesce(excluded.unit_kg, planning_sku.unit_kg), upload_id = excluded.upload_id`, [id, s.sku, s.name, s.uom || 'NOS', s.unitKg, up]);
    await q('DELETE FROM planning_production WHERE plant_id = $1 AND date = ANY($2::date[])', [id, dates]);
    await q('INSERT INTO planning_production (plant_id, date, sku, qty, uom, upload_id) SELECT $1, d, s, n, u, $6 FROM unnest($2::date[], $3::text[], $4::numeric[], $5::text[]) AS t(d, s, n, u)',
      [id, rows.map((r) => r.date), rows.map((r) => r.sku), rows.map((r) => r.qty), rows.map((r) => r.uom), up]);
    if (f.shutdowns.length) await q('INSERT INTO planning_shutdown (plant_id, date, reason, upload_id) SELECT $1, d, r, $4 FROM unnest($2::date[], $3::text[]) AS t(d, r) ON CONFLICT (plant_id, date) DO UPDATE SET reason = excluded.reason, upload_id = excluded.upload_id',
      [id, f.shutdowns.map((s) => s.date), f.shutdowns.map((s) => s.reason), up]);
    await log(q, user, id, null, 'Production history uploaded', `${file.name}: ${f.days} days, ${f.from} to ${f.to}`);
  });
  // an accepted test error was accepted for the old figures: a new test that fails has to be looked at again
  const { state } = await withUser(user.id, (q) => loadPlantData(q, user.id, id));
  if (state.on && !state.model?.test.passes) await withUserWrite(user.id, async (q) => {
    await setModel(q, user, id, false, false, 'New production history: its test needs a new decision', state.model?.test ?? null);
    await log(q, user, id, null, `SKU plan switched off for ${label}`, `The new production history does not pass the test: ${state.model?.test.why ?? state.why}`);
  });
  return out;
}

/** The Excel to send a factory, asking for the days its meter can be trusted. */
export async function productionTemplate(user: SessionUser, id: number): Promise<{ name: string; data: Uint8Array }> {
  const { inputs, through } = await withUser(user.id, (q) => loadPlantData(q, user.id, id));
  const runs: { from: string; to: string; n: number }[] = [];
  for (const { date } of trustedDays(inputs.days, inputs.billTod)) {
    const r = runs.at(-1);
    if (r && date <= addDays(r.to, 8)) { r.to = date; r.n++; } else runs.push({ from: date, to: date, n: 1 });      // a week's gap in the meter doesn't split the request
  }
  const long = runs.filter((r) => r.n >= 14), periods = long.length ? long.slice(-3) : [{ from: addDays(through, -60), to: through, n: 0 }];
  const have = periods.reduce((s, r) => s + r.n, 0), need = Math.round(AVG_MONTH_DAYS * 6);      // two months to learn from, four to test on
  return { name: `${inputs.label}_production_history.xlsx`, data: await historyTemplate({ plant: inputs.label, periods, until: have < need ? addDays(through, need - have + 7) : null }) };
}
export { MAX_FILE_BYTES };
