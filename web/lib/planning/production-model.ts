// How a plant's tonnes turn into its daily load, and how far that has been out month by month. Pure.
import { monthDays, weekday } from './calendar.ts';
import { caseWeight, FAMILY_LABEL, familyOf, packWeight } from './families.ts';
import { groupBy, median, nnls, rollingMedian, roundEven, sum } from './stats.ts';
import { MIN_TEST_MONTHS, WAPE_GATE, type BillTod, type Contribution, type MeterDay, type ProductionRow } from './types.ts';

const FAMILY_MIN_DAYS = 10;       // a family made on fewer days is counted in Other
const LEVEL_DAYS = 30;            // the season: actual against the model over the last training days
const MIN_TRAIN = 60, MIN_TEST = 8;
const FULL_MONTH_DAYS = 25;

interface TrainDay { date: string; month: string; kwh: number; x: number[]; t: number }
interface Fit { intercept: number; coef: number[]; level: number }
export interface TestMonth { month: string; wape: number; days: number }
export interface ModelTest { months: TestMonth[]; wape: number | null; bias: number | null; days: number; passes: boolean; why: string }
export interface Sku { sku: string; name: string; family: string; uom: string; unitKg: number | null; recentQty: number; usualQty: number; lastMade: string }
export interface ProductionModel {
  kind: 'family' | 'total'; families: string[]; familyOf: Record<string, string>;
  intercept: number; coef: Record<string, number>; level: number; weekday: number[];
  test: ModelTest; trainDays: number; trainFrom: string; trainTo: string;
  familyFit: { intercept: number; coef: Record<string, number>; level: number; wape: number };
  skus: Sku[]; usualMonths: string[];
}

/** Days whose meter can be used with the production of that day: the plant's whole-file level, and the bill's kVAh. */
export function trustedDays(days: readonly MeterDay[], tod: readonly BillTod[]): { date: string; kwh: number }[] {
  const d = days.map((x) => {
    const v = x.demand.filter((k): k is number => k != null);
    return { date: x.date, month: x.date.slice(0, 7), kwh: sum(v), gap: v.length < 96, peak: v.length ? Math.max(...v) : NaN };
  });
  const full = d.filter((x) => !x.gap);
  const med = median(full.map((x) => x.kwh)), peak = median(full.map((x) => x.peak));
  const metered = new Map([...groupBy(d, (x) => x.month)].map(([m, r]) => [m, sum(r.map((x) => x.kwh))]));
  const billed = new Map([...groupBy(tod, (t) => t.month)].flatMap(([m, r]) => { const k = sum(r.map((x) => x.kvah ?? 0)); return r.length >= 3 && k > 0 ? [[m, k] as const] : []; }));
  const ratio = d.map((x) => (billed.has(x.month) ? Math.round((metered.get(x.month)! / billed.get(x.month)!) * 1000) / 1000 : NaN));
  const level = median(d.filter((x, i) => ratio[i]! >= 0.8 && !x.gap).map((x) => x.kwh));
  const roll = rollingMedian(d.map((x) => x.kwh), 7, 4);
  return d.filter((x, i) => !(x.gap || x.kwh > 3 * med || x.peak > 4 * peak || ratio[i]! < 0.8 || (Number.isNaN(ratio[i]!) && roll[i]! < 0.6 * level)))
    .map((x) => ({ date: x.date, kwh: x.kwh }));
}

/** Each row with a weight and a family: the table's own weight first, the one in the name where it has none. */
export function weigh(rows: readonly ProductionRow[]): (ProductionRow & { family: string })[] {
  return rows.map((r) => {
    const family = r.family || familyOf(r.name);
    if (r.kg != null) return { ...r, family };
    const unitKg = r.unitKg ?? (r.uom === 'KG' ? 1 : r.uom === 'T' ? 1000 : r.uom === 'CAR' ? caseWeight(r.name) : packWeight(r.name));
    return { ...r, family, unitKg, kg: unitKg == null ? null : unitKg * r.qty };
  });
}

const dot = (f: Fit, x: readonly number[]) => { let s = f.intercept; for (let i = 0; i < x.length; i++) s += f.coef[i]! * x[i]!; return s; };
function fit(rows: readonly TrainDay[], pick: (r: TrainDay) => number[]): Fit {
  const [intercept, ...coef] = nnls(rows.map((r) => [1, ...pick(r)]), rows.map((r) => r.kwh)) as [number, ...number[]];
  const f: Fit = { intercept, coef, level: 1 };
  f.level = median(rows.slice(-LEVEL_DAYS).map((r) => r.kwh / dot(f, pick(r))));
  return f;
}
const wape = (r: readonly { kwh: number; pred: number }[]) => sum(r.map((x) => Math.abs(x.kwh - x.pred))) / Math.max(sum(r.map((x) => Math.abs(x.kwh))), 1e-9);

/** One test per calendar month: fitted on everything before the month, scored on the month. */
function backtest(rows: readonly TrainDay[], pick: (r: TrainDay) => number[]): { months: TestMonth[]; wape: number; bias: number; days: number } {
  const scored: { kwh: number; pred: number }[] = [], months: TestMonth[] = [];
  for (const m of [...new Set(rows.map((r) => r.month))]) {
    const train = rows.filter((r) => r.month < m), test = rows.filter((r) => r.month === m);
    if (train.length < MIN_TRAIN || test.length < MIN_TEST) continue;
    const f = fit(train, pick);
    const s = test.map((r) => ({ kwh: r.kwh, pred: dot(f, pick(r)) * f.level }));
    scored.push(...s);
    months.push({ month: m, wape: wape(s), days: s.length });
  }
  return { months, days: scored.length, wape: scored.length ? wape(scored) : NaN, bias: scored.length ? sum(scored.map((s) => s.pred - s.kwh)) / Math.max(sum(scored.map((s) => s.kwh)), 1) : NaN };
}

export function verdict(months: readonly TestMonth[]): { passes: boolean; why: string } {
  if (months.length < MIN_TEST_MONTHS) return { passes: false, why: `${months.length} of the ${MIN_TEST_MONTHS} test months needed` };
  const over = months.filter((m) => m.wape > WAPE_GATE);
  return over.length ? { passes: false, why: `${over.length === 1 ? 'one month is' : `${over.length} months are`} above the ${WAPE_GATE * 100}% limit` } : { passes: true, why: `all ${months.length} test months within ${WAPE_GATE * 100}%` };
}

/** The model for a plant with daily production; an error in plain words when there is not enough to fit one. */
export function productionModel(rowsIn: readonly ProductionRow[], days: readonly MeterDay[], tod: readonly BillTod[]): ProductionModel {
  const rows = weigh(rowsIn);
  if (!rows.length) throw new Error('no production history yet');
  // tonnes per day and family; families made on few days are folded into Other
  const made = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const d = made.get(r.date) ?? made.set(r.date, new Map()).get(r.date)!;
    d.set(r.family, (d.get(r.family) ?? 0) + (r.kg ?? 0));
  }
  const raw = [...new Set(rows.map((r) => r.family))].sort();
  const active = (f: string) => [...made.values()].filter((d) => (d.get(f) ?? 0) > 0).length;
  const famOf = Object.fromEntries(raw.map((f) => [f, active(f) >= FAMILY_MIN_DAYS && f !== 'UNASSIGNED' ? f : 'OTHER']));
  const totals = new Map<string, number>();
  for (const d of made.values()) for (const [f, kg] of d) totals.set(famOf[f]!, (totals.get(famOf[f]!) ?? 0) + kg);
  const families = [...totals.keys()].sort().sort((a, b) => totals.get(b)! - totals.get(a)!);

  const train: TrainDay[] = trustedDays(days, tod).flatMap(({ date, kwh }) => {
    const d = made.get(date);
    if (!d) return [];
    const x = families.map((f) => sum([...d].filter(([g]) => famOf[g] === f).map(([, kg]) => kg / 1000)));
    const t = sum(x);
    return t > 0 ? [{ date, month: date.slice(0, 7), kwh, x, t }] : [];
  });
  if (train.length < MIN_TRAIN + MIN_TEST) throw new Error(`only ${train.length} days have both production and a trusted meter; at least ${MIN_TRAIN + MIN_TEST} are needed`);

  const byFam = (r: TrainDay) => r.x, byTotal = (r: TrainDay) => [r.t];
  const tf = backtest(train, byFam), tt = backtest(train, byTotal);
  const useFam = tf.wape + 0.005 < tt.wape, pick = useFam ? byFam : byTotal, names = useFam ? families : ['total_t'], bt = useFam ? tf : tt;
  const f = fit(train, pick), ff = fit(train, byFam);
  const rr = train.map((r) => ({ wd: weekday(r.date), v: r.kwh / (dot(f, pick(r)) * f.level) })), mid = median(rr.map((r) => r.v));
  const wd = Array.from({ length: 7 }, (_, k) => { const v = rr.filter((r) => r.wd === k).map((r) => r.v); return v.length ? 1 + 0.5 * (median(v) / mid - 1) : 1; });
  const obj = (n: string[], c: number[]) => Object.fromEntries(n.map((k, i) => [k, c[i]!]));

  // the SKU list: the recent level (last three full months) and the usual one (every full month)
  const perMonth = groupBy(rows, (r) => r.date.slice(0, 7));
  const full = [...perMonth].filter(([, r]) => new Set(r.map((x) => x.date)).size >= FULL_MONTH_DAYS).map(([m]) => m).sort();
  const recent = new Set(full.slice(-3)), all = new Set(full);
  const skus = [...groupBy(rows, (r) => r.sku)].map(([sku, r]) => {
    const last = r.at(-1)!, inM = (s: Set<string>) => r.filter((x) => s.has(x.date.slice(0, 7)));
    const w = median(r.map((x) => x.unitKg ?? NaN));
    return { sku, name: last.name, family: last.family, uom: last.uom, unitKg: Number.isNaN(w) ? null : w,
      recentQty: roundEven(sum(inM(recent).map((x) => x.qty)) / Math.max(recent.size, 1)), usualQty: roundEven(sum(inM(all).map((x) => x.qty)) / Math.max(all.size, 1)),
      lastMade: r.reduce((m, x) => (x.date > m ? x.date : m), ''), t: sum(inM(recent).map((x) => x.kg ?? 0)) };
  }).sort((a, b) => b.t - a.t || (a.sku < b.sku ? -1 : 1)).map(({ t: _t, ...s }) => s);

  return {
    kind: useFam ? 'family' : 'total', families, familyOf: famOf, intercept: f.intercept, coef: obj(names, f.coef), level: f.level, weekday: wd,
    test: { months: bt.months, days: bt.days, wape: Number.isNaN(bt.wape) ? null : bt.wape, bias: Number.isNaN(bt.bias) ? null : bt.bias, ...verdict(bt.months) },
    trainDays: train.length, trainFrom: train[0]!.date, trainTo: train.at(-1)!.date,
    familyFit: { intercept: ff.intercept, coef: obj(families, ff.coef), level: ff.level, wape: tf.wape }, skus, usualMonths: full,
  };
}

/** The month's load from SKU quantities, spread over the days not in `notPlanned` (days off, and a revision's earlier days). */
export function loadFromSkus(m: ProductionModel, month: string, qty: Record<string, number>, notPlanned: ReadonlySet<string>):
{ perDay: Record<string, number>; tonnes: number; familyT: Record<string, number> } {
  const by = new Map(m.skus.map((s) => [s.sku, s])), familyT: Record<string, number> = {};
  for (const [k, q] of Object.entries(qty)) {
    const s = by.get(k);
    if (!s) continue;
    const f = m.familyOf[s.family] ?? 'OTHER';
    familyT[f] = (familyT[f] ?? 0) + (q * (s.unitKg ?? 0)) / 1000;
  }
  const tonnes = sum(Object.values(familyT)), days = monthDays(month).filter((d) => !notPlanned.has(d)), n = Math.max(days.length, 1);
  const base = m.intercept + sum(Object.entries(m.coef).map(([f, c]) => c * ((f === 'total_t' ? tonnes : familyT[f] ?? 0) / n)));
  return { perDay: Object.fromEntries(days.map((d) => [d, base * m.level * m.weekday[weekday(d)]!])), tonnes, familyT };
}

/** Estimated energy per family: tonnes × the family's kWh per tonne × the season level, plus the plant's base load. */
export function contribution(m: ProductionModel, familyT: Record<string, number>, days: number): Contribution {
  const f = m.familyFit;
  const rows = Object.entries(familyT).map(([family, tonnes]) => {
    const kwhPerT = (f.coef[family] ?? 0) * f.level;
    return { family, label: FAMILY_LABEL[family] ?? family, tonnes, kwhPerT, mwh: (tonnes * kwhPerT) / 1000 };
  }).sort((a, b) => b.mwh - a.mwh);
  const baseMwh = (f.intercept * f.level * days) / 1000, totalMwh = baseMwh + sum(rows.map((r) => r.mwh));
  return { baseMwh, totalMwh, families: rows.map((r) => ({ ...r, share: totalMwh ? r.mwh / totalMwh : 0 })), wape: f.wape };
}
