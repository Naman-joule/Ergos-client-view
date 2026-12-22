// The plant manager's SKU plan for a month: what the file says, and everything wrong with it. Nothing is guessed: errors stop the
// plan from being used, warnings are for a person to look at. A SKU that is blank or not in the file is planned at zero. Pure.
import { monthDays } from './calendar.ts';
import { PlanError } from './rules.ts';
import { dateOf, listed, norm, NOT_CALCULATED, numberOf, textOf, UNIT_NAME, unitOf, type Cell, type SheetIn } from './sheet-file.ts';

const HEADINGS = {
  sku: ['sku code', 'sku', 'material code', 'item code', 'material number', 'material no', 'material', 'code'],
  qty: ['planned quantity', 'planned qty', 'plan quantity', 'plan qty', 'planned units', 'production quantity', 'production qty', 'quantity', 'qty', 'planned', 'plan'],
  unit: ['unit', 'uom', 'units'],
  name: ['sku name', 'name', 'description', 'material description', 'item name', 'sku description'],
};
type Cols = Record<keyof typeof HEADINGS, number>;
const FOR = /^plan for:\s*([^\s,]+),\s*(\d{4}-\d{2})(?:,\s*from\s+(\d{4}-\d{2}-\d{2}))?$/i;

export interface PlanSku { sku: string; name: string; uom: string; unitKg: number | null }
export interface OddSku { sku: string; name: string; usual: number; planned: number; tonnes: number }
export interface SkuFileCheck {
  qty: Record<string, number>; offDays: string[] | null; errors: string[]; errorCount: number; warnings: string[];
  odd: OddSku[]; oddCount: number; skusPlanned: number; planT: number; usualT: number;
}

export function header(rows: Cell[][]): { at: number; col: Cols } | null {
  for (let i = 0; i < Math.min(rows.length, 25); i++) {
    const cells = rows[i]!.map(norm);
    const col = Object.fromEntries(Object.entries(HEADINGS).map(([k, names]) => [k, names.map((n) => cells.indexOf(n)).find((x) => x >= 0) ?? -1])) as Cols;
    if (col.sku >= 0 && col.qty >= 0) return { at: i, col };
  }
  return null;
}

/** `usual`: each SKU's usual quantity over the same days. `start`: in a revision, the first day the quantities cover. */
export function readSkuPlan(sheets: SheetIn[], c: { skus: readonly PlanSku[]; usual: Record<string, number>; plant: string; month: string; start: string | null }): SkuFileCheck {
  const found = sheets.flatMap((s) => { const h = header(s.rows); return h ? [{ ...s, ...h }] : []; });
  if (!found.length) throw new PlanError('No table found: the file needs a “SKU code” column and a “Planned quantity” column.');
  const { rows, at, col } = found[0]!, { plant, month, start, usual } = c, errors: string[] = [], warnings: string[] = [];
  if (col.unit < 0) warnings.push('No unit column: quantities were read in each SKU’s own unit (cartons, pieces or packs).');
  if (found.length > 1) warnings.push(`Only the sheet “${found[0]!.name}” was read. Also with a SKU table: ${listed(found.slice(1).map((f) => f.name))}.`);
  for (const cell of rows.slice(0, at).flat()) {
    const m = FOR.exec(textOf(cell));
    if (!m) continue;
    if (m[1]!.toUpperCase() !== plant.toUpperCase() || m[2] !== month) errors.push(`This file is for ${m[1]}, ${m[2]}, not ${plant}, ${month}.`);
    else if ((m[3] ?? null) !== start) errors.push(`This file covers ${m[3] ? `the days from ${m[3]}` : 'the whole month'}, but this plan needs ${start ? `the days from ${start} only` : 'the whole month'}. Use the template from this page.`);
  }

  const known = new Map(c.skus.map((s) => [s.sku.toUpperCase(), s])), qty = new Map<string, number>(), seen = new Map<string, number>(), unknown: string[] = [];
  const count = (sku: string, n: number) => seen.set(sku, (seen.get(sku) ?? 0) + n);
  for (let i = at + 1; i < rows.length; i++) {
    const r = rows[i]!, get = (k: keyof Cols) => (col[k] < 0 ? null : r[col[k]] ?? null);
    const code = textOf(get('sku')), q = get('qty'), line = `Row ${i + 1}`;
    if (q === NOT_CALCULATED) { errors.push(`${line}: the quantity is a formula with no result, or an error. Fix it in Excel, save, and upload again.`); continue; }
    if (!code) {
      const name = norm(get('name'));
      if (numberOf(q) && name && !name.includes('total')) errors.push(`${line}: “${textOf(get('name')).slice(0, 40)}” has a quantity but no SKU code.`);
      continue;
    }
    if (norm(code).includes('total')) continue;
    const s = known.get(code.replace(/\s+/g, '').toUpperCase());
    if (!s) { if (q != null && numberOf(q) !== 0) unknown.push(code.slice(0, 40)); continue; }
    if (q == null) { count(s.sku, 0); if (!qty.has(s.sku)) qty.set(s.sku, 0); continue; }
    count(s.sku, 1);
    let n = numberOf(q);
    if (n == null || n < 0 || n > 1e9) { errors.push(`${line}: “${textOf(q).slice(0, 20)}” is not a quantity (${s.sku}).`); continue; }
    if (textOf(get('unit'))) {
      const u = unitOf(get('unit'));
      if ((u === 'KG' || u === 'T') && u !== s.uom) {
        if (!s.unitKg) { errors.push(`${line}: ${s.sku} has no weight on record, so ${UNIT_NAME[u]} cannot be used. Give ${UNIT_NAME[s.uom] ?? s.uom}.`); continue; }
        n = (n * (u === 'T' ? 1000 : 1)) / s.unitKg;
      } else if (u !== s.uom) { errors.push(`${line}: unit “${textOf(get('unit')).slice(0, 12)}” for ${s.sku}, which is counted in ${UNIT_NAME[s.uom] ?? s.uom}.`); continue; }
    }
    qty.set(s.sku, (qty.get(s.sku) ?? 0) + n);
  }

  const kg = new Map(c.skus.map((s) => [s.sku, s.unitKg ?? 0])), nameOf = new Map(c.skus.map((s) => [s.sku, s.name]));
  const tonnes = (e: Iterable<[string, number]>) => { let t = 0; for (const [k, v] of e) t += v * (kg.get(k) ?? 0); return t / 1000; };
  const planT = tonnes(qty), usualT = tonnes(Object.entries(usual)), n0 = (x: number) => Math.round(x).toLocaleString('en-IN');
  const size = (k: string[]) => { const t = tonnes(k.map((s) => [s, usual[s] ?? 0])); return t >= 1 ? `${n0(t)} t` : 'under 1 t in all'; };
  if (!errors.length && !(planT > 0)) errors.push('No planned quantity in the file.');
  const twice = [...seen].filter(([, n]) => n > 1).map(([k]) => k);
  if (twice.length) warnings.push(`${twice.length} SKU codes appear more than once; their quantities were added: ${listed(twice, 4)}.`);
  if (unknown.length) warnings.push(`${unknown.length} SKU codes are not in the production history, so they are left out: ${listed(unknown, 6)}.`);
  const missing = Object.keys(usual).filter((k) => usual[k]! > 0 && !seen.has(k));
  if (missing.length) warnings.push(`${missing.length} SKUs usually made (${size(missing)}) are not in the file, so they are planned at zero.`);
  const blank = [...seen].filter(([k, n]) => n === 0 && (usual[k] ?? 0) > 0).map(([k]) => k);
  if (blank.length) warnings.push(`${blank.length} SKUs usually made (${size(blank)}) were left blank, so they are planned at zero.`);
  if (planT > 0 && usualT > 0 && (planT / usualT < 0.5 || planT / usualT > 1.5)) {
    warnings.push(`The plan is ${Math.round((planT / usualT) * 100)}% of the usual quantity. Check that it covers ${start ? `only the days from ${start}` : 'the whole month'} and is in the right unit.`);
  }
  const odd = [...qty].flatMap(([sku, b]): OddSku[] => {
    const a = usual[sku] ?? 0, gap = ((b - a) * (kg.get(sku) ?? 0)) / 1000;
    return seen.get(sku) && Math.abs(gap) >= Math.max(0.005 * usualT, 1) && (b > 3 * a || b < a / 3)
      ? [{ sku, name: nameOf.get(sku) ?? sku, usual: Math.round(a), planned: Math.round(b * 10) / 10, tonnes: Math.round(gap * 10) / 10 }] : [];
  }).sort((a, b) => Math.abs(b.tonnes) - Math.abs(a.tonnes));

  const days = monthDays(month), offSheet = sheets.find((s) => /off|shutdown|holiday/.test(norm(s.name))), off = new Set<string>();
  for (const [i, r] of (offSheet?.rows ?? []).entries()) {
    const v = r[0];
    if (v == null || ['date', 'day', 'days off'].includes(norm(v))) continue;
    const d = dateOf(v);
    if (!d) errors.push(`Days off, row ${i + 1}: “${textOf(v).slice(0, 20)}” is not a date.`);
    else if (!days.includes(d)) errors.push(`Days off, row ${i + 1}: ${d} is not in ${month}.`);
    else if (start && d < start) warnings.push(`Days off: ${d} is before ${start}, so it is ignored. Earlier days stay as they were bid.`);
    else off.add(d);
  }
  if (off.size && off.size === days.filter((d) => d >= (start ?? '')).length) errors.push('Every day the plan covers is marked off.');
  return {
    qty: Object.fromEntries([...qty].map(([k, v]) => [k, Math.round(v * 1000) / 1000])), offDays: off.size ? [...off].sort() : null,
    errors: errors.slice(0, 50), errorCount: errors.length, warnings: warnings.slice(0, 20), odd: odd.slice(0, 10), oddCount: odd.length,
    skusPlanned: [...qty.values()].filter((v) => v > 0).length, planT: Math.round(planT * 10) / 10, usualT: Math.round(usualT * 10) / 10,
  };
}
