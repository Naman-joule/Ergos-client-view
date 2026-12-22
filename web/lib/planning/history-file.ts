// A factory's past, from Excel or CSV: monthly totals for its Normal month, and daily production by SKU for the load model. Pure.
import { PlanError } from './rules.ts';
import { dateOf, listed, monthOf, norm, NOT_CALCULATED, numberOf, textOf, unitOf, type Cell, type SheetIn } from './sheet-file.ts';

/** A monthly history: the first column that reads as months, and the first numeric column besides it. */
export function readMonthly(sheets: SheetIn[]): { month: string; value: number }[] {
  const all = sheets.flatMap((s) => { const rows = s.rows.filter((r) => r.some((c) => c != null)); return rows.length ? [rows] : []; });
  if (!all.length) throw new PlanError('The file is empty.');
  for (const rows of all) {
    const width = Math.max(...rows.map((r) => r.length)), share = (body: Cell[][], ok: (r: Cell[]) => boolean) => body.filter(ok).length / Math.max(body.length, 1);
    // headings may be on any of the first rows, or missing
    for (let top = 0; top < Math.min(10, rows.length); top++) {
      const body = rows.slice(top);
      const m = Array.from({ length: width }, (_, i) => i).find((i) => monthOf(body[0]![i]) && share(body, (r) => !!monthOf(r[i])) >= 0.8);
      if (m == null) continue;
      if (body.some((r) => r.includes(NOT_CALCULATED))) throw new PlanError('The file has formulas with no result, or errors. Fix them in Excel, save, and upload again.');
      const v = Array.from({ length: width }, (_, i) => i).find((i) => i !== m && share(body, (r) => numberOf(r[i]) != null) >= 0.8);
      if (v == null) throw new PlanError('No numeric column found next to the months.');
      const by = new Map<string, number>();
      for (const r of body) {
        const k = monthOf(r[m]), x = numberOf(r[v]);
        if (!k || x == null) continue;
        if (x < 0) throw new PlanError(`${k} is negative. Check the column.`);
        by.set(k, (by.get(k) ?? 0) + x);
      }
      const out = [...by].map(([month, value]) => ({ month, value })).sort((a, b) => (a.month < b.month ? -1 : 1));
      if (out.length < 3 || out.length > 120) throw new PlanError(`${out.length} months read: need 3 to 120.`);
      if (out.some((r) => r.value > 1e8)) throw new PlanError('A month in the file is too large to be right. Check the column and its unit.');
      if (!out.some((r) => r.value > 0)) throw new PlanError('Every month in the file is zero.');
      return out;
    }
  }
  throw new PlanError('No column of months found, such as 2025-10 or Oct-2025.');
}

export interface ProductionFile {
  rows: { date: string; sku: string; qty: number; uom: string }[];
  skus: { sku: string; name: string; uom: string; unitKg: number | null }[];
  shutdowns: { date: string; reason: string | null }[];
  answers: { question: string; answer: string }[];
  errors: string[]; errorCount: number; warnings: string[];
  days: number; from: string | null; to: string | null; tonnes: number;
}

const COLS = {
  date: ['date (dd-mm-yyyy)', 'date', 'production date', 'posting date'], sku: ['sku code', 'sku', 'material code', 'material', 'item code', 'code'],
  qty: ['quantity made', 'quantity', 'qty', 'production quantity', 'produced quantity'], unit: ['unit', 'uom', 'units'],
  name: ['sku name', 'name', 'description', 'material description'], kg: ['net weight of one unit (kg)', 'net weight (kg)', 'net kg', 'net weight', 'weight', 'unit kg'],
  reason: ['reason', 'remarks'],
};
type ColKey = keyof typeof COLS;
function table(sheets: SheetIn[], name: RegExp, need: ColKey[], avoid?: RegExp) {
  const named = sheets.filter((s) => name.test(norm(s.name))), pool = named.length ? named : sheets.filter((s) => !avoid?.test(norm(s.name)));
  for (const s of pool) {
    for (let i = 0; i < Math.min(s.rows.length, 25); i++) {
      const cells = s.rows[i]!.map(norm), col = Object.fromEntries(Object.entries(COLS).map(([k, n]) => [k, n.map((x) => cells.indexOf(norm(x))).find((x) => x >= 0) ?? -1])) as Record<ColKey, number>;
      if (need.every((k) => col[k] >= 0)) return { rows: s.rows, at: i, get: (r: Cell[], k: ColKey): Cell => (col[k] < 0 ? null : r[col[k]] ?? null) };
    }
  }
  return null;
}
const CODE = /^[\w./#+ -]{1,60}$/;

/** `today`: IST; production cannot be dated later. `known`: SKUs already on record, whose weight and name need not be sent again. */
export function readProduction(sheets: SheetIn[], c: { today: string; known: ReadonlyMap<string, { uom: string }> }): ProductionFile {
  const prod = table(sheets, /^production/, ['date', 'sku', 'qty'], /weight|shutdown|start here/);
  if (!prod) throw new PlanError('No Production sheet found: it needs Date, SKU code, Quantity made and Unit columns.');
  const errors: string[] = [], warnings: string[] = [], err = (s: string) => { errors.push(s); };

  const weights = table(sheets, /weight/, ['sku', 'kg'], /production|shutdown|start here/), skus = new Map<string, ProductionFile['skus'][number]>();
  for (const [i, r] of (weights?.rows ?? []).entries()) {
    if (i <= weights!.at || r.every((x) => x == null)) continue;
    const sku = textOf(weights!.get(r, 'sku')).replace(/\s+/g, ' ').toUpperCase(), kg = weights!.get(r, 'kg'), w = numberOf(kg), u = unitOf(weights!.get(r, 'unit')), line = `SKU weights, row ${i + 1}`;
    if (!sku) { if (kg != null) err(`${line}: a weight with no SKU code.`); continue; }
    if (!CODE.test(sku)) { err(`${line}: “${sku.slice(0, 30)}” is not a SKU code.`); continue; }
    if (kg != null && (w == null || !(w > 0) || w > 2000)) { err(`${line}: “${textOf(kg).slice(0, 20)}” is not a weight in kg.`); continue; }
    if (textOf(weights!.get(r, 'unit')) && !u) { err(`${line}: unit “${textOf(weights!.get(r, 'unit')).slice(0, 12)}” is not CAR, NOS, PAC, KG or T.`); continue; }
    const old = skus.get(sku);
    if (old && old.unitKg != null && w != null && Math.abs(old.unitKg - w) > 1e-9) { err(`${line}: ${sku} is listed twice with different weights.`); continue; }
    skus.set(sku, { sku, name: textOf(weights!.get(r, 'name')).slice(0, 300) || old?.name || sku, uom: u ?? '', unitKg: w ?? old?.unitKg ?? null });
  }

  const made = new Map<string, ProductionFile['rows'][number]>(), units = new Map<string, string>(); let added = 0;
  for (let i = prod.at + 1; i < prod.rows.length; i++) {
    const r = prod.rows[i]!;
    if (r.every((x) => x == null)) continue;
    const line = `Production, row ${i + 1}`, d = prod.get(r, 'date'), date = dateOf(d), sku = textOf(prod.get(r, 'sku')).replace(/\s+/g, ' ').toUpperCase(), q = prod.get(r, 'qty'), n = numberOf(q);
    if (norm(d).includes('total') || sku.includes('TOTAL')) continue;
    if (q === NOT_CALCULATED) { err(`${line}: the quantity is a formula with no result, or an error. Fix it in Excel, save, and upload again.`); continue; }
    if (d == null && !sku && q == null) continue;
    if (!date) { err(`${line}: “${textOf(d).slice(0, 20)}” is not a date.`); continue; }
    if (date > c.today) { err(`${line}: ${date} is in the future.`); continue; }
    if (date < '2023-01-01') { err(`${line}: ${date} is too long ago to be right.`); continue; }
    if (!sku) { err(`${line}: no SKU code.`); continue; }
    if (!CODE.test(sku)) { err(`${line}: “${sku.slice(0, 30)}” is not a SKU code.`); continue; }
    if (n == null || n < 0 || n > 1e9) { err(`${line}: “${textOf(q).slice(0, 20)}” is not a quantity (${sku}).`); continue; }
    const said = prod.get(r, 'unit'), uom = textOf(said) ? unitOf(said) : skus.get(sku)?.uom || c.known.get(sku)?.uom || null;
    if (!uom) { err(textOf(said) ? `${line}: unit “${textOf(said).slice(0, 12)}” is not CAR, NOS, PAC, KG or T.` : `${line}: no unit for ${sku}.`); continue; }
    const first = units.get(sku) ?? skus.get(sku)?.uom;
    if (first && first !== uom) { err(`${line}: ${sku} is in ${uom} here and in ${first} elsewhere in the file.`); continue; }
    units.set(sku, uom);
    const k = `${date}|${sku}`, old = made.get(k);
    if (old) { old.qty += n; added++; } else made.set(k, { date, sku, qty: n, uom });
  }
  if (!made.size && !errors.length) throw new PlanError('The Production sheet has no rows.');
  if (added) warnings.push(`${added} rows repeat a SKU on the same day; their quantities were added.`);
  for (const [sku, uom] of units) {
    const s = skus.get(sku);
    if (s) s.uom = uom; else if (!c.known.has(sku)) skus.set(sku, { sku, name: sku, uom, unitKg: null });
  }
  const self = (u: string) => (u === 'KG' ? 1 : u === 'T' ? 1000 : null);
  for (const s of skus.values()) s.unitKg ??= self(s.uom);
  const bare = [...units.keys()].filter((k) => skus.has(k) && skus.get(k)!.unitKg == null && !c.known.has(k));
  if (bare.length) warnings.push(`${bare.length} SKUs have no weight. One is read from the name where it gives one, otherwise the SKU counts as no tonnes: ${listed(bare, 5)}.`);

  const off = table(sheets, /shutdown|days off|holiday/, ['date'], /production|weight|start here/), shutdowns = new Map<string, string | null>();
  if (off && sheets.some((s) => /shutdown|days off|holiday/.test(norm(s.name)))) for (let i = off.at + 1; i < off.rows.length; i++) {
    const r = off.rows[i]!, v = off.get(r, 'date');
    if (v == null) continue;
    const d = dateOf(v);
    if (!d) err(`Shutdown days, row ${i + 1}: “${textOf(v).slice(0, 20)}” is not a date.`); else shutdowns.set(d, textOf(off.get(r, 'reason')).slice(0, 200) || null);
  }
  const start = sheets.find((s) => norm(s.name) === 'start here');
  const answers = (start?.rows ?? []).flatMap((r) => (/^[1-6]\. /.test(textOf(r[0])) && textOf(r[1]) ? [{ question: textOf(r[0]).slice(0, 200), answer: textOf(r[1]).slice(0, 500) }] : []));
  if (answers.some((a) => a.question.startsWith('1.') && !/day made/i.test(a.answer))) warnings.push('The factory says the dates are not the day the goods were made. The test month by month will show how far out that is.');
  if (answers.some((a) => a.question.startsWith('3.') && !/^net$/i.test(a.answer))) warnings.push('The factory did not confirm that the weights are net.');

  const rows = [...made.values()].sort((a, b) => (a.date === b.date ? (a.sku < b.sku ? -1 : 1) : a.date < b.date ? -1 : 1));
  let kg = 0;
  for (const r of rows) kg += r.qty * (skus.get(r.sku)?.unitKg ?? 0);
  return { rows, skus: [...skus.values()], shutdowns: [...shutdowns].map(([date, reason]) => ({ date, reason })).sort((a, b) => (a.date < b.date ? -1 : 1)), answers, errors: errors.slice(0, 50), errorCount: errors.length, warnings,
    days: new Set(rows.map((r) => r.date)).size, from: rows[0]?.date ?? null, to: rows.at(-1)?.date ?? null, tonnes: Math.round(kg / 100) / 10 };
}
