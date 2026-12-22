import 'server-only';
import { createHash } from 'node:crypto';
import type { SessionUser } from './auth';
import { withUser, withUserWrite, type Query } from './db';
import { log } from './planning-factory';
import { bidZip } from './planning/bid-csv';
import { monthDays, monthName, nextMonth } from './planning/calendar';
import { FAMILY_LABEL } from './planning/families';
import { packPlan, unpackPlan, type PackedPlan } from './planning/pack';
import { limitsFor, planMonth, revisionStart, seasonOf, settlementOf, snapshot, type SeasonRow } from './planning/plan';
import { labelOf } from './planning/plants';
import { NoteError, noteAvailable, noteSummary, writeNote, type StrategyNote } from './planning/strategy-note';
import { prevMonthLevel } from './planning/baseline';
import type { ProductionModel } from './planning/production-model';
import { canonical, cleanInputs, cleanReason, emptyInputs, heldBack, lockedContent, PlanError, reviseInputs, seasonQty, usualQty, withQty } from './planning/rules';
import { readSheets } from './planning/sheet-file';
import { readSkuPlan, type SkuFileCheck } from './planning/sku-file';
import type { LimitEntry, Limits, PlanInputs, PlanResult, PlanTotals, Revision, SeasonChoice, Settlement } from './planning/types';
import { planWorkbook, skuTemplate } from './planning/xlsx';
import { loadLimit, loadPlantData, loadPrices, loadSeason, loadWindows, plannedPlants, type PlantData } from './queries/planning';
import { istToday } from './time';

// A month plan from request to database: worked out from live data while it is a draft, and fixed, bids included, once locked.

export interface SkuFileMark { upload_id: number; filename: string; at: string; by: string; skus: number; tonnes: number; qty: Record<string, number> }
interface Row {
  status: 'draft' | 'locked'; version: number; inputs: PlanInputs; limits: Limits | null; settlement: Settlement | null; totals: PlanTotals | null; result: PackedPlan | null;
  hash: string | null; through: string | null; locked_at: string | null; locked_by: number | null; locked_by_name: string | null; revision: Revision | null; sku_file: SkuFileMark | null;
}
const COLS = 'status, version, inputs, limits, settlement, totals, result, hash, data_through::text AS through, locked_at::text AS locked_at, locked_by, locked_by_name, revision, sku_file';
const NEW: Row = { status: 'draft', version: 0, inputs: emptyInputs(), limits: null, settlement: null, totals: null, result: null, hash: null, through: null, locked_at: null, locked_by: null, locked_by_name: null, revision: null, sku_file: null };
const first = (month: string) => `${month}-01`;

async function getRow(q: Query, id: number, month: string): Promise<Row> {
  const [r] = await q<Row>(`SELECT ${COLS} FROM planning_month WHERE plant_id = $1 AND month = $2::date`, [id, first(month)]);
  return r ?? NEW;
}
/** Saves over the version it was read at. Someone else's save in between is never overwritten. */
async function putRow(q: Query, user: SessionUser, id: number, month: string, r: Row): Promise<number> {
  const v = [id, first(month), r.status, r.inputs, r.limits, r.settlement, r.totals, r.result, r.hash, r.through, r.locked_at, r.locked_by, r.locked_by_name, r.revision, r.sku_file, user.id, user.name]
    .map((x) => (x && typeof x === 'object' ? JSON.stringify(x) : x));
  const names = 'status, inputs, limits, settlement, totals, result, hash, data_through, locked_at, locked_by, locked_by_name, revision, sku_file, updated_by, updated_by_name'.split(', ');
  const [out] = r.version === 0
    ? await q<{ version: number }>(`INSERT INTO planning_month (plant_id, month, ${names.join(', ')}) VALUES (${v.map((_, i) => `$${i + 1}`).join(', ')}) ON CONFLICT DO NOTHING RETURNING version`, v)
    : await q<{ version: number }>(`UPDATE planning_month SET ${names.map((n, i) => `${n} = $${i + 3}`).join(', ')}, version = version + 1, updated_at = now()
        WHERE plant_id = $1 AND month = $2::date AND version = $${v.length + 1} RETURNING version`, [...v, r.version]);
  if (!out) throw new PlanError('Someone else changed this plan while you were working on it. Reload the page to see their version.', 409);
  return out.version;
}

interface Ctx { data: PlantData; row: Row; model: ProductionModel | null; limit: LimitEntry | undefined; choice: SeasonChoice; season: SeasonRow }
async function context(q: Query, user: SessionUser, id: number, month: string): Promise<Ctx> {
  const data = await loadPlantData(q, user.id, id), row = await getRow(q, id, month), season = await loadSeason(q, id, month.slice(0, 4));
  return { data, row, model: data.state.on ? data.state.model : null, limit: await loadLimit(q, id), season, choice: seasonOf(season, month) };
}

/** The next month's consumption, which settles this month's purchases: from its saved plan, else its seasonality level. */
async function settlement(q: Query, c: Ctx, id: number, month: string): Promise<{ settle: Settlement; windows: Awaited<ReturnType<typeof loadWindows>> }> {
  const m = nextMonth(month), next = await getRow(q, id, m), choice = seasonOf(m.slice(0, 4) === month.slice(0, 4) ? c.season : await loadSeason(q, id, m.slice(0, 4)), m), windows = await loadWindows(q, id, m);
  if (!windows.length) throw new PlanError(`There are no ToD hours for ${monthName(m)}: ${c.data.plant.label} has no bill to take them from yet.`);
  const has = next.version > 0, inputs = has ? withQty(next.status === 'locked' ? next.inputs : cleanInputs(next.inputs, { month: m, choice, model: c.model, rev: next.revision }), m, choice, c.model, next.revision) : null;
  const level = inputs && { production: 'its SKU plan', pct_prev: '% of the month before', season: 'its seasonality level', mw: 'its seasonality level' }[inputs.mode] + (inputs.mw_segments.length ? ' and operating MW' : '');
  return { settle: settlementOf(c.data.plant, month, { inputs, rev: next.revision, source: has ? `the ${next.status} ${monthName(m)} plan (${level})` : null }, choice, c.model, windows), windows };
}

async function draft(q: Query, c: Ctx, id: number, month: string, inputs: PlanInputs): Promise<PlanResult> {
  const { settle, windows } = await settlement(q, c, id, month);
  try {
    return planMonth({ plant: c.data.plant, month, inputs, limits: c.limit, seasonChoice: c.choice, model: c.model, settlement: settle, settleWindows: windows, prices: await loadPrices(q, month), revision: c.row.revision });
  } catch (e) { throw e instanceof PlanError ? e : new PlanError(`This month can’t be worked out: ${(e as Error).message}.`); }
}

/** A locked plan as it was locked, with what has changed around it since. */
async function locked(q: Query, c: Ctx, id: number, month: string): Promise<PlanResult> {
  const r = unpackPlan(c.row.result!), flags = [...r.flags], total = (s: Settlement) => Object.values(s.load_kwh).reduce((a, x) => a + x, 0);
  const now = limitsFor(c.limit, c.data.plant), stop = now.noc_mw == null ? null : heldBack(r, now, c.data.plant.label);
  if (stop) flags.unshift({ flag: 'LIMITS_CHANGED_SINCE_LOCK', detail: `No bid sheets: ${stop}` });
  const live = await settlement(q, c, id, month).then((s) => s.settle).catch(() => null);
  if (live && Math.abs(total(live) - total(r.settlement)) > 0.01 * total(r.settlement)) {
    const mwh = (s: Settlement) => Math.round(total(s) / 1000).toLocaleString('en-IN');
    flags.push({ flag: 'NEXT_MONTH_CHANGED_SINCE_LOCK', detail: `${monthName(live.month)} consumption was ${mwh(r.settlement)} MWh when locked and is now ${mwh(live)} MWh. The bids still use the locked figure: unlock or revise to update them.` });
  }
  return { ...r, flags };
}

export interface PlanSkuRow { sku: string; name: string; family: string; familyLabel: string; uom: string; unitKg: number | null; usual: number; season: number }
export interface PlanDoc {
  id: number; label: string; name: string; month: string; days: string[]; today: string; through: string;
  status: 'draft' | 'locked'; version: number; inputs: PlanInputs; season: SeasonChoice;
  lock: { hash: string; at: string; by: string } | null;
  revision: { from: string; no: number; by: string | null; reason: string | null; canCancel: boolean; start: string | null } | null;
  skuFile: SkuFileMark | null; limit: LimitEntry; connectedMw: number | null; normalMwh: number; prev: { mwhDay: number | null; source: string };
  skus: PlanSkuRow[] | null; modelNote: string | null;
  /** Claude's strategy note for the locked plan, while it is the plan the note was written for; `noteReady`: one can be written here */
  note: StrategyNote | null; noteReady: boolean;
  /** the draft was set by SKU quantities, and the factory's SKU plan has been switched off since */
  skuPlanLost: boolean;
  log: { at: string; by: string; action: string; reason: string | null }[];
}
/** The note saved with a locked plan, if it was written for this lock. */
const savedNote = (r: Row): StrategyNote | null => {
  const n = (r.totals as { note?: StrategyNote } | null)?.note;
  return r.status === 'locked' && n && n.hash === r.hash ? n : null;
};
const pageDoc = async (q: Query, c: Ctx, id: number, month: string): Promise<PlanDoc> => {
  const { data: { plant: p, state, through }, row: r, model } = c, rev = r.revision;
  const entries = await q<PlanDoc['log'][number]>(`SELECT to_char(at AT TIME ZONE 'Asia/Kolkata', 'DD Mon, HH24:MI') AS at, by_name AS by, action, reason FROM planning_log
    WHERE plant_id = $1 AND (month = $2::date OR month IS NULL) ORDER BY planning_log.at DESC, id DESC LIMIT 40`, [id, first(month)]);
  const usual = model && usualQty(model, month, rev), season = model && seasonQty(model, month, c.choice, rev), prev = prevMonthLevel(p, month);
  return {
    id, label: p.label, name: p.name, month, days: monthDays(month), today: istToday(), through, status: r.status, version: r.version, season: c.choice,
    inputs: r.status === 'locked' ? r.inputs : cleanInputs(r.inputs, { month, choice: c.choice, model, rev }),
    lock: r.status === 'locked' ? { hash: r.hash!, at: r.locked_at!, by: r.locked_by_name ?? 'Joulewise' } : null,
    revision: rev ? { from: rev.from, no: rev.no, by: rev.by ?? null, reason: rev.reason ?? null, canCancel: r.status === 'draft' && !!rev.base, start: revisionStart(rev) } : null,
    skuFile: r.sku_file, limit: c.limit ?? {}, connectedMw: p.connectedMw, normalMwh: p.normalKwh / 1000, prev: { mwhDay: prev.kwhDay == null ? null : prev.kwhDay / 1000, source: prev.source },
    skus: model && model.skus.map((s) => ({ sku: s.sku, name: s.name, family: s.family, familyLabel: FAMILY_LABEL[s.family] ?? s.family, uom: s.uom, unitKg: s.unitKg, usual: usual![s.sku]!, season: season![s.sku]! })),
    note: savedNote(r), noteReady: noteAvailable(),
    modelNote: model ? null : state.rows ? 'Switch it on from the Production page' : 'Needs this factory’s production history', skuPlanLost: r.status === 'draft' && r.inputs.mode === 'production' && !model, log: entries,
  };
};

export interface PlanView { doc: PlanDoc; plan: PackedPlan }
export function openPlan(user: SessionUser, id: number, month: string): Promise<PlanView> {
  return withUser(user.id, async (q) => {
    const c = await context(q, user, id, month), doc = await pageDoc(q, c, id, month);
    return { doc, plan: packPlan(c.row.status === 'locked' ? await locked(q, c, id, month) : await draft(q, c, id, month, doc.inputs)) };
  });
}

const sameVersion = (row: Row, version: unknown) => { if (row.version !== version) throw new PlanError('Someone else changed this plan while you were working on it. Reload the page to see their version.', 409); };
const mustBeDraft = (row: Row) => { if (row.status === 'locked') throw new PlanError('The plan is locked. Unlock or revise it first.', 409); };

/** Works a draft out and saves it when something changed. */
export async function savePlan(user: SessionUser, id: number, month: string, body: Record<string, unknown>): Promise<{ version: number; inputs: PlanInputs; plan: PackedPlan }> {
  const { c, inputs, res } = await withUser(user.id, async (q) => {
    const c = await context(q, user, id, month);
    mustBeDraft(c.row); sameVersion(c.row, body.version);
    const inputs = cleanInputs(body.inputs, { month, choice: c.choice, model: c.model, rev: c.row.revision });
    return { c, inputs, res: await draft(q, c, id, month, inputs) };
  });
  const changed = canonical(inputs) !== canonical(c.row.inputs), version = changed ? await withUserWrite(user.id, (q) => putRow(q, user, id, month, { ...c.row, inputs })) : c.row.version;
  return { version, inputs, plan: packPlan(res) };
}

export async function lockPlan(user: SessionUser, id: number, month: string, body: Record<string, unknown>): Promise<void> {
  const { c, inputs, res } = await withUser(user.id, async (q) => {
    const c = await context(q, user, id, month);
    mustBeDraft(c.row); sameVersion(c.row, body.version);
    const inputs = { ...cleanInputs(body.inputs, { month, choice: c.choice, model: c.model, rev: c.row.revision }), season_choice: c.choice };
    return { c, inputs, res: await draft(q, c, id, month, inputs) };
  });
  const bad = res.checks.filter((k) => !k.ok);
  if (bad.length) throw new PlanError(`Not locked. Checks failed: ${bad.map((k) => k.check).join(', ')}.`);
  let revision = c.row.revision;
  if (revision) { const { base: _, ...rest } = revision; revision = rest; }      // the plan it could go back to is only for a draft
  const hash = createHash('sha256').update(lockedContent(res, inputs, revision, c.data.through)).digest('hex').slice(0, 16);
  await withUserWrite(user.id, async (q) => {
    await putRow(q, user, id, month, { ...c.row, status: 'locked', inputs, limits: res.limits, settlement: res.settlement, totals: res.totals, result: packPlan(res), hash, through: c.data.through,
      locked_at: new Date().toISOString(), locked_by: user.id, locked_by_name: user.name, revision });
    await log(q, user, id, month, revision ? `Revision from ${revision.from} locked` : 'Locked', null, hash);
  });
}

export function unlockPlan(user: SessionUser, id: number, month: string, body: Record<string, unknown>): Promise<void> {
  const reason = cleanReason(body.reason);
  if (!reason) throw new PlanError('Say why the plan is unlocked.');
  return withUserWrite(user.id, async (q) => {
    const row = await getRow(q, id, month);
    if (row.status !== 'locked') throw new PlanError('The plan is not locked.', 409);
    sameVersion(row, body.version);
    await putRow(q, user, id, month, { ...row, status: 'draft', limits: null, settlement: null, totals: null, result: null, hash: null, through: null, locked_at: null, locked_by: null, locked_by_name: null });
    await log(q, user, id, month, 'Unlocked', reason, row.hash);
  });
}

/** Turns a locked plan into a draft that keeps every day before `from` exactly as bid. */
export function revisePlan(user: SessionUser, id: number, month: string, body: Record<string, unknown>): Promise<void> {
  const reason = cleanReason(body.reason), start = typeof body.from === 'string' ? body.from : '';
  return withUserWrite(user.id, async (q) => {
    const row = await getRow(q, id, month);
    if (row.status !== 'locked') throw new PlanError('Only a locked plan is revised. Change a draft directly.', 409);
    sameVersion(row, body.version);
    const inputs = reviseInputs({ month, inputs: row.inputs, old: row.revision, start, reason, today: istToday() });
    const { version: _, ...base } = row;
    const revision: Revision = { from: start, no: (row.revision?.no ?? 0) + 1, started_at: new Date().toISOString(), by: user.name, reason, basis: row.hash!, days: snapshot(unpackPlan(row.result!).blocks, start), base };
    await putRow(q, user, id, month, { ...NEW, version: row.version, inputs, revision });
    await log(q, user, id, month, `Revision from ${start} started`, reason, row.hash);
  });
}

export function cancelRevision(user: SessionUser, id: number, month: string, body: Record<string, unknown>): Promise<void> {
  return withUserWrite(user.id, async (q) => {
    const row = await getRow(q, id, month);
    if (row.status === 'locked' || !row.revision?.base) throw new PlanError('There is no revision to cancel.', 409);
    sameVersion(row, body.version);
    await putRow(q, user, id, month, { ...(row.revision.base as unknown as Row), version: row.version });
    await log(q, user, id, month, `Revision from ${row.revision.from} cancelled`);
  });
}

/** The bid files of a locked plan. Each download is recorded with the bids it held. */
export async function issueBids(user: SessionUser, id: number, month: string, format: 'csv' | 'xlsx'): Promise<{ name: string; type: string; data: Uint8Array }> {
  const { row, res } = await withUser(user.id, async (q) => {
    const row = await getRow(q, id, month);
    if (row.status !== 'locked') throw new PlanError('Lock the plan first. Bid sheets come only from a locked plan.', 409);
    const res = unpackPlan(row.result!), { plant } = await loadPlantData(q, user.id, id), stop = heldBack(res, limitsFor(await loadLimit(q, id), plant), plant.label);
    if (stop) throw new PlanError(stop, 409);
    return { row, res };
  });
  const start = revisionStart(row.revision), tail = start ? `_from_${start.slice(8)}` : '', label = labelOf(id)!;
  const data = format === 'csv' ? bidZip({ plant: label, month, from: start, blocks: res.blocks })
    : await planWorkbook(res, { note: savedNote(row)?.text ?? null, hash: row.hash!, by: row.locked_by_name ?? 'Joulewise', at: new Date(row.locked_at!).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) });
  const days = Object.fromEntries(res.days.flatMap((d, i) => { const b = res.blocks.slice(i * 96, i * 96 + 96); return d.kept ? [] : [[d.date, { mw: b.map((x) => x.mw), price: b.map((x) => (x.mw > 0 ? x.maxPrice : 0)) }]]; }));
  await withUserWrite(user.id, async (q) => {
    const now = await getRow(q, id, month);
    if (now.hash !== row.hash) throw new PlanError('The plan changed while its files were being made. Reload the page.', 409);
    await q('INSERT INTO planning_bid_issue (plant_id, month, hash, by_id, by_name, format, days, totals) VALUES ($1, $2::date, $3, app_user_id(), $4, $5, $6, $7)', [id, first(month), row.hash, user.name, format, JSON.stringify(days), JSON.stringify(res.totals)]);
    await log(q, user, id, month, format === 'csv' ? 'Bid sheets downloaded' : 'Excel summary downloaded', null, row.hash);
  });
  return format === 'csv' ? { name: `${label}_IEX_bids_${month}${tail}.zip`, type: 'application/zip', data }
    : { name: `${label}_IEX_bid_plan_${month}${tail}.xlsx`, type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', data };
}

const needModel = (c: Ctx) => { if (!c.model) throw new PlanError(`${c.data.plant.label} has no SKU model in use, so SKU quantities can’t set its level yet. See the Production page.`); return c.model; };
export function skuTemplateFile(user: SessionUser, id: number, month: string): Promise<{ name: string; data: Uint8Array }> {
  return withUser(user.id, async (q) => {
    const c = await context(q, user, id, month), m = needModel(c), start = revisionStart(c.row.revision);
    return { name: `${c.data.plant.label}_SKU_plan_${month}${start ? `_from_${start.slice(8)}` : ''}.xlsx`, data: await skuTemplate({ plant: c.data.plant.label, plantName: c.data.plant.name, month, start, skus: m.skus, usual: usualQty(m, month, c.row.revision) }) };
  });
}

/** Checks a plant manager's file; with `apply`, keeps the file and puts its quantities in the draft. */
export async function skuFile(user: SessionUser, id: number, month: string, file: { name: string; data: Uint8Array }, apply: { version: unknown; inputs: unknown } | null): Promise<SkuFileCheck> {
  const sheets = await readSheets(file.data, file.name);
  const { c, check, m } = await withUser(user.id, async (q) => {
    const c = await context(q, user, id, month);
    mustBeDraft(c.row);
    const m = needModel(c);
    return { c, m, check: readSkuPlan(sheets, { skus: m.skus, usual: usualQty(m, month, c.row.revision), plant: c.data.plant.label, month, start: revisionStart(c.row.revision) }) };
  });
  if (!apply) return check;
  if (check.errorCount) throw new PlanError(`Fix the file first: ${check.errors[0]}`);
  sameVersion(c.row, apply.version);
  const was = apply.inputs && typeof apply.inputs === 'object' ? (apply.inputs as Record<string, unknown>) : { ...c.row.inputs };
  const inputs = cleanInputs({ ...was, mode: 'production', qty: check.qty, ...(check.offDays ? { off_days: check.offDays } : {}) }, { month, choice: c.choice, model: m, rev: c.row.revision });
  const { odd: _o, errors: _e, qty: _q, ...summary } = check;
  await withUserWrite(user.id, async (q) => {
    const [up] = await q<{ id: number }>(`INSERT INTO planning_upload (plant_id, month, kind, filename, content, summary, by_id, by_name) VALUES ($1, $2::date, 'sku_plan', $3, $4, $5, app_user_id(), $6) RETURNING id`,
      [id, first(month), file.name, Buffer.from(file.data), JSON.stringify(summary), user.name]);
    await putRow(q, user, id, month, { ...c.row, inputs, sku_file: { upload_id: up!.id, filename: file.name, at: new Date().toISOString(), by: user.name, skus: check.skusPlanned, tonnes: check.planT, qty: check.qty } });
    await log(q, user, id, month, 'SKU plan uploaded', `${file.name}, ${check.planT.toLocaleString('en-IN')} t`.slice(0, 300));
  });
  return check;
}

export interface PlantStatus { id: number; label: string; name: string; status: 'none' | 'draft' | 'locked'; noc: number | null }
/** Every factory's plan status for a month: cheap, no meter data. */
export async function planStatuses(q: Query, month: string): Promise<PlantStatus[]> {
  const plants = await plannedPlants(q), ids = plants.map((p) => p.id);
  const st = await q<{ id: number; status: 'draft' | 'locked' }>('SELECT plant_id AS id, status FROM planning_month WHERE plant_id = ANY($1::int[]) AND month = $2::date', [ids, first(month)]);
  const li = await q<{ id: number; noc: number | null }>('SELECT plant_id AS id, noc_mw::float8 AS noc FROM planning_limit WHERE plant_id = ANY($1::int[])', [ids]);
  return plants.map((p) => ({ ...p, status: st.find((s) => s.id === p.id)?.status ?? 'none', noc: li.find((l) => l.id === p.id)?.noc ?? null }));
}

const NOTE_GAP_MS = 60_000;      // one note a minute per plan: each costs a Claude API call
/** Has Claude write the strategy note for a locked plan, and keeps it with the lock. A plan changed meanwhile keeps no note. */
export async function strategyNote(user: SessionUser, id: number, month: string): Promise<{ note: StrategyNote }> {
  const { row, res } = await withUser(user.id, async (q) => {
    const row = await getRow(q, id, month);
    if (row.status !== 'locked') throw new PlanError('Lock the plan first. The note explains a locked plan.', 409);
    const old = savedNote(row);
    if (old && Date.now() - Date.parse(old.at) < NOTE_GAP_MS) throw new PlanError('A note was written for this plan less than a minute ago. Reload the page to see it.', 409);
    return { row, res: unpackPlan(row.result!) };
  });
  let made;
  try { made = await writeNote(noteSummary(res, { hash: row.hash!, at: row.locked_at! }, row.inputs.mode)); }
  catch (e) { throw e instanceof NoteError ? new PlanError(e.message, 503) : e; }
  const note: StrategyNote = { ...made, hash: row.hash!, at: new Date().toISOString(), by: user.name };
  await withUserWrite(user.id, async (q) => {
    const [ok] = await q<{ ok: number }>(`UPDATE planning_month SET totals = jsonb_set(coalesce(totals, '{}'::jsonb), '{note}', $3::jsonb), updated_by = app_user_id(), updated_by_name = $5, updated_at = now()
      WHERE plant_id = $1 AND month = $2::date AND status = 'locked' AND hash = $4 RETURNING 1 AS ok`, [id, first(month), JSON.stringify(note), row.hash, user.name]);
    if (!ok) throw new PlanError('The plan changed while the note was being written. Reload the page and write it again.', 409);
    await log(q, user, id, month, 'Strategy note written', null, row.hash);
  });
  return { note };
}
