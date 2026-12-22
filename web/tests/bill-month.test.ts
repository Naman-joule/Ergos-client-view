import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addMonths, billOfTrade, monthLabel, repriceRows, resolveBillMonth, type DayRates } from '../lib/bill-month.ts';
import type { SavingsRow } from '../lib/queries/savings';

const TODAY = '2026-12-10';

test('month helpers', () => {
  assert.equal(addMonths('2026-12', 1), '2027-01');
  assert.equal(addMonths('2027-01', -1), '2026-12');
  assert.equal(addMonths('2026-03', -14), '2025-01');
  assert.equal(monthLabel('2027-01'), 'January 2027');
  assert.equal(billOfTrade('2026-11-30'), '2026-12');
  assert.equal(billOfTrade('2026-12-01'), '2027-01');
});

test('Realised opens on the current bill, which settles the whole previous month', () => {
  const bm = resolveBillMonth({}, TODAY);
  assert.equal(bm.view, 'realised');
  assert.equal(bm.bill, '2026-12');
  assert.equal(bm.tariffDay, '2026-12-01');
  assert.deepEqual(bm.trade, { from: '2026-11-01', to: '2026-11-30' });
  assert.equal(bm.partial, false);
  assert.equal(bm.explicit, false);
});

test('Projected is the next bill: this month’s trades so far', () => {
  const bm = resolveBillMonth({ view: 'projected', bill: '2026-05' }, TODAY);   // bill= is ignored
  assert.equal(bm.view, 'projected');
  assert.equal(bm.bill, '2027-01');
  assert.equal(bm.tariffDay, '2027-01-01');
  assert.deepEqual(bm.trade, { from: '2026-12-01', to: '2026-12-09' });
  assert.equal(bm.partial, true);
});

test('Projected on the 1st has no trade days yet but stays a valid range', () => {
  const bm = resolveBillMonth({ view: 'projected' }, '2026-12-01');
  assert.deepEqual(bm.trade, { from: '2026-12-01', to: '2026-12-01' });
  assert.equal(bm.partial, true);
});

test('a January bill settles the previous year’s December', () => {
  const bm = resolveBillMonth({ bill: '2026-01' }, TODAY);
  assert.deepEqual(bm.trade, { from: '2025-12-01', to: '2025-12-31' });
  assert.equal(bm.explicit, true);
});

test('Realised never goes past the current bill; bad input falls back to it', () => {
  assert.equal(resolveBillMonth({ bill: '2027-03' }, TODAY).bill, '2026-12');
  assert.equal(resolveBillMonth({ bill: '2026-13' }, TODAY).bill, '2026-12');
  assert.equal(resolveBillMonth({ bill: ['2026-10', '2026-09'] }, TODAY).bill, '2026-10');
});

test('an older ?from= link lands on the bill that settles that month', () => {
  const bm = resolveBillMonth({ from: '2026-10-05', to: '2026-10-20' }, TODAY);
  assert.equal(bm.bill, '2026-11');
  assert.equal(bm.explicit, true);
});

const row = (over: Partial<SavingsRow>): SavingsRow => ({
  trade_date: '2026-11-03', volume_cleared_kwh: 1000, iex_energy_charge: 4000, iex_total_cost: 5000, avg_landed_iex_tariff: 5,
  ctu_transmission_charges: 0, stu_transmission_charges: 0, distribution_charges: 0, nldc_application_fees: 0, nldc_scheduling_buy: 0,
  sldc_scheduling_charges: 0, fees: 0, igst: 0, css: 0, distribution_loss_pct: null, ctu_loss_pct: null, stu_loss_pct: null,
  grid_total_cost: 8000, avg_grid_tariff: 8, electricity_duty_amount: 0, net_savings_per_day: 3000, percent_below_grid: 37.5,
  excel_file_path: null, statement_docx_path: null, pdf_report_path: null, zip_bundle_path: null, is_locked: true, ...over,
});
const rates = (r: Record<string, DayRates>) => new Map(Object.entries(r));

test('same tariff in both months: figures equal ergOS’s', () => {
  const [r] = repriceRows([row({})], rates({ '2026-11-03': { trade: 7.9, bill: 7.9 } }));
  assert.equal(r!.grid_total_cost, 8000);
  assert.equal(r!.net_savings_per_day, 3000);
  assert.equal(r!.avg_grid_tariff, 8);
  assert.equal(r!.percent_below_grid, 37.5);
  assert.equal(r!.repriced, true);
});

test('a tariff rise raises grid cost and savings; IEX cost and units are untouched', () => {
  const [r] = repriceRows([row({})], rates({ '2026-11-03': { trade: 8, bill: 9 } }));
  assert.equal(r!.grid_total_cost, 9000);
  assert.equal(r!.avg_grid_tariff, 9);
  assert.equal(r!.net_savings_per_day, 4000);
  assert.equal(r!.iex_total_cost, 5000);
  assert.equal(r!.volume_cleared_kwh, 1000);
  assert.ok(Math.abs(r!.percent_below_grid! - 44.444) < 0.01);
});

test('ergOS savings that deduct more than the IEX cost are kept, shifted only by the grid change', () => {
  // ergOS's net savings aren't grid - IEX (here 2,500, not 3,000): the page must never recompute them as that
  const base = row({ net_savings_per_day: 2500, percent_below_grid: 31.25 });
  const [same] = repriceRows([base], rates({ '2026-11-03': { trade: 8, bill: 8 } }));
  assert.equal(same!.net_savings_per_day, 2500);
  assert.equal(same!.percent_below_grid, 31.25);
  const [up] = repriceRows([base], rates({ '2026-11-03': { trade: 8, bill: 9 } }));
  assert.equal(up!.grid_total_cost, 9000);
  assert.equal(up!.net_savings_per_day, 3500);
});

test('a tariff cut can turn a day negative', () => {
  const [r] = repriceRows([row({})], rates({ '2026-11-03': { trade: 8, bill: 4 } }));
  assert.equal(r!.grid_total_cost, 4000);
  assert.equal(r!.net_savings_per_day, -1000);
});

test('days without rates, volume or grid cost are left as ergOS has them', () => {
  const rows = [row({ trade_date: '2026-11-04' }), row({ volume_cleared_kwh: 0 }), row({ grid_total_cost: 0 })];
  const out = repriceRows(rows, rates({ '2026-11-03': { trade: 8, bill: 9 }, '2026-11-04': { trade: null, bill: 9 } }));
  assert.deepEqual(out, rows);
});

test('far-off dates in the URL fall back to the current bill instead of failing', () => {
  for (const sp of [{ from: '9999-12-31', to: '9999-12-31' }, { from: '2099-01-01' }, { bill: '0000-01' }, { bill: '1899-12' }, { from: '0001-01-01' }]) {
    const bm = resolveBillMonth(sp, TODAY);
    assert.equal(bm.bill, TODAY.slice(0, 7), JSON.stringify(sp));
  }
});
