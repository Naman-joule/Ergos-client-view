import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linkOf, productionDetail, productionSummary } from '../lib/planning/production-view.ts';
import type { BillTod, MeterDay, ProductionRow } from '../lib/planning/types.ts';

// Made-up factory: 40 days, 100 to 140 t a day, the meter 20 MWh a day plus 80 kWh a tonne.
const days = Array.from({ length: 40 }, (_, i) => new Date(Date.UTC(2026, 8, 1 + i)).toISOString().slice(0, 10));
const tonnes = days.map((_, i) => 100 + (i % 5) * 10);
const meter: MeterDay[] = days.map((date, i) => ({ date, demand: Array(96).fill((20_000 + 80 * tonnes[i]!) / 96), solar: null }));
const rows: ProductionRow[] = days.flatMap((date, i) => [
  { date, sku: 'A1', name: 'Aloo Bhujia 1 KG', uom: 'KG', qty: tonnes[i]! * 600, unitKg: null, kg: null },
  { date, sku: 'B2', name: 'Soan Papdi 250 GM', uom: 'PCS', qty: tonnes[i]! * 1600, unitKg: null, kg: null },
]);
const tod: BillTod[] = [];

test('linkOf: the exact line and r = 1 for points on a line; null below 10 days or with no spread', () => {
  const k = linkOf(Array.from({ length: 12 }, (_, i) => ({ t: i, kwh: 500 + 3 * i })))!;
  assert.ok(Math.abs(k.slope - 3) < 1e-9 && Math.abs(k.base - 500) < 1e-9 && Math.abs(k.r - 1) < 1e-9 && k.n === 12);
  assert.equal(linkOf(Array.from({ length: 9 }, (_, i) => ({ t: i, kwh: i }))), null);
  assert.equal(linkOf(Array.from({ length: 12 }, () => ({ t: 5, kwh: 7 }))), null);
});

test('productionDetail: tonnes, the link to the meter, months, families and SKUs', () => {
  const d = productionDetail(rows, meter, tod);
  const total = tonnes.reduce((a, x) => a + x, 0) * 1.0;   // 0.6 t from kg + 0.4 t from 250 g packs, per tonne
  assert.ok(Math.abs(d.summary.tonnes - total) < 1e-6);
  assert.equal(d.summary.days, 40);
  assert.ok(d.summary.link && Math.abs(d.summary.link.slope - 80) < 1e-6 && Math.abs(d.summary.link.base - 20_000) < 1e-6);
  assert.deepEqual(d.months.map((m) => m.month), ['2026-09', '2026-10']);
  assert.equal(d.months[0]!.days, 30);
  assert.ok(Math.abs(d.months.reduce((a, m) => a + (m.tonnes ?? 0), 0) - total) < 1e-6);
  assert.deepEqual(d.families.series.map((s) => s.label).sort(), ['Sev and bhujia', 'Sweets'].sort());
  assert.deepEqual(d.skus.map((s) => [s.sku, s.how]), [['A1', 'Given in kg'], ['B2', 'Pack weight in the name']]);
  assert.equal(d.skus[1]!.unitKg, 0.25);
  assert.equal(d.points.length, 40);
  assert.deepEqual(productionSummary(rows, meter, tod), d.summary);
});

test('productionDetail: no production gives empty lists, not an error', () => {
  const d = productionDetail([], meter, tod);
  assert.equal(d.from, null);
  assert.equal(d.summary.link, null);
  assert.deepEqual([d.months, d.skus, d.points, d.families.series], [[], [], [], []]);
});
