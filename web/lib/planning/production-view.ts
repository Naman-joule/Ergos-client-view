// What a factory's production history says, for the Production page: tonnes by family and month, production against the
// meter, how closely the day's tonnes follow the day's meter, and every SKU with where its weight came from. Pure.
import { FAMILY_LABEL } from './families.ts';
import { trustedDays, weigh } from './production-model.ts';
import { groupBy, sum } from './stats.ts';
import type { BillTod, MeterDay, ProductionRow } from './types.ts';

const TOP_FAMILIES = 5;           // the largest families each get a colour; the rest are one "Other"
const RECENT_DAYS = 14;           // the meter is suspect when most of these were not trusted

export interface ProductionLink { slope: number; base: number; r: number; n: number }    // kWh per tonne, kWh a day, Pearson r, days
export interface ProductionSummary { days: number; tonnes: number; trusted: number; link: ProductionLink | null; meterSuspect: boolean }
export interface ProductionMonth { month: string; tonnes: number | null; mwh: number; days: number; untrusted: number; billPct: number | null }
export interface ProductionSkuRow { sku: string; name: string; family: string; unitKg: number | null; qty: number; uom: string; t: number; rows: number; first: string; last: string; how: string }
export interface ProductionDetail {
  summary: ProductionSummary; from: string | null; to: string | null; top: string | null;
  families: { months: string[]; series: { key: string; label: string; values: number[] }[]; all: { label: string; values: number[] }[] };
  months: ProductionMonth[]; points: { d: string; t: number; mwh: number; ok: boolean }[]; skus: ProductionSkuRow[];
}

/** Least squares of the day's kWh on its tonnes, with the correlation; null with fewer than 10 days. */
export function linkOf(points: readonly { t: number; kwh: number }[]): ProductionLink | null {
  const n = points.length;
  if (n < 10) return null;
  const mx = sum(points.map((p) => p.t)) / n, my = sum(points.map((p) => p.kwh)) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (const p of points) { sxy += (p.t - mx) * (p.kwh - my); sxx += (p.t - mx) ** 2; syy += (p.kwh - my) ** 2; }
  if (!sxx || !syy) return null;
  const slope = sxy / sxx;
  return { slope, base: my - slope * mx, r: sxy / Math.sqrt(sxx * syy), n };
}

const weightSource = (r: ProductionRow, onRecord: boolean): string =>
  onRecord ? 'Weight on record' : r.unitKg == null ? 'No weight found' : r.uom === 'KG' ? 'Given in kg' : r.uom === 'T' ? 'Given in tonnes' : r.uom === 'CAR' ? 'Carton weight in the name' : 'Pack weight in the name';

/** Day totals the page and the readiness table both use. */
function base(rowsIn: readonly ProductionRow[], meter: readonly MeterDay[], tod: readonly BillTod[]) {
  const rows = weigh(rowsIn), tDay = new Map<string, number>(), onRecord = new Set(rowsIn.flatMap((r) => (r.kg != null ? [r.sku] : [])));
  for (const r of rows) tDay.set(r.date, (tDay.get(r.date) ?? 0) + (r.kg ?? 0) / 1000);
  const trusted = new Map(trustedDays(meter, tod).map((d) => [d.date, d.kwh]));
  const kwhDay = new Map(meter.map((d) => [d.date, sum(d.demand.filter((k): k is number => k != null))]));
  const fitted = [...tDay].flatMap(([d, t]) => (t > 0 && trusted.has(d) ? [{ t, kwh: trusted.get(d)! }] : []));
  const recent = meter.slice(-RECENT_DAYS), suspect = recent.length >= 7 && recent.filter((d) => !trusted.has(d.date)).length > recent.length / 2;
  return { rows, onRecord, tDay, trusted, kwhDay, summary: { days: tDay.size, tonnes: sum([...tDay.values()]), trusted: fitted.length, link: linkOf(fitted), meterSuspect: suspect } as ProductionSummary };
}

export const productionSummary = (rows: readonly ProductionRow[], meter: readonly MeterDay[], tod: readonly BillTod[]): ProductionSummary => base(rows, meter, tod).summary;

export function productionDetail(rowsIn: readonly ProductionRow[], meter: readonly MeterDay[], tod: readonly BillTod[]): ProductionDetail {
  const { rows, onRecord, tDay, trusted, kwhDay, summary } = base(rowsIn, meter, tod);
  const from = rows[0]?.date ?? null, to = rows.at(-1)?.date ?? null;

  // the months from the first production to the last meter or production day
  const last = [to, meter.at(-1)?.date].filter((x): x is string => !!x).sort().at(-1);
  const months = from && last ? [...new Set([...tDay.keys(), ...kwhDay.keys()].map((d) => d.slice(0, 7)))].filter((m) => m >= from.slice(0, 7) && m <= last.slice(0, 7)).sort() : [];

  // tonnes by family and month: the largest families, the rest as Other; the table lists every family
  const famMonth = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const f = famMonth.get(r.family) ?? famMonth.set(r.family, new Map()).get(r.family)!;
    f.set(r.date.slice(0, 7), (f.get(r.date.slice(0, 7)) ?? 0) + (r.kg ?? 0) / 1000);
  }
  const ranked = [...famMonth].map(([key, m]) => ({ key, label: FAMILY_LABEL[key] ?? key, values: months.map((x) => m.get(x) ?? 0) })).sort((a, b) => sum(b.values) - sum(a.values));
  const big = ranked.filter((f) => f.key !== 'UNASSIGNED' && f.key !== 'OTHER').slice(0, TOP_FAMILIES), rest = ranked.filter((f) => !big.includes(f));
  const series = [...big, ...(rest.length ? [{ key: 'OTHER', label: 'Other', values: months.map((_, i) => sum(rest.map((f) => f.values[i]!))) }] : [])];

  // production and meter by month, with the days the meter was not trusted and the meter against the bill
  const billed = new Map([...groupBy(tod, (t) => t.month)].flatMap(([m, r]) => { const k = sum(r.map((x) => x.kvah ?? 0)); return r.length >= 3 && k > 0 ? [[m, k] as const] : []; }));
  const byMonth = months.map((m): ProductionMonth => {
    const ds = meter.filter((d) => d.date.startsWith(m)), mwh = sum(ds.map((d) => kwhDay.get(d.date)!)) / 1000, t = [...tDay].filter(([d]) => d.startsWith(m));
    return { month: m, tonnes: t.length ? sum(t.map(([, v]) => v)) : null, mwh, days: ds.length, untrusted: ds.filter((d) => !trusted.has(d.date)).length,
      billPct: billed.has(m) && mwh ? (mwh * 1000) / billed.get(m)! : null };
  });

  const points = [...tDay].flatMap(([d, t]) => (t > 0 && kwhDay.get(d) ? [{ d, t, mwh: kwhDay.get(d)! / 1000, ok: trusted.has(d) }] : []));

  const skus = [...groupBy(rows, (r) => r.sku)].map(([sku, r]): ProductionSkuRow => {
    const l = r.at(-1)!, w = r.find((x) => x.unitKg != null)?.unitKg ?? null;
    return { sku, name: l.name, family: FAMILY_LABEL[l.family] ?? l.family, unitKg: w, qty: sum(r.map((x) => x.qty)), uom: l.uom, t: sum(r.map((x) => (x.kg ?? 0) / 1000)),
      rows: r.length, first: r[0]!.date, last: l.date, how: weightSource({ ...l, unitKg: w }, onRecord.has(sku)) };
  }).sort((a, b) => b.t - a.t || (a.sku < b.sku ? -1 : 1));

  return { summary, from, to, top: skus[0]?.name ?? null, families: { months, series, all: ranked.map(({ label, values }) => ({ label, values })) }, months: byMonth, points, skus };
}
