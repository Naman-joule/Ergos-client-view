import { test } from 'node:test';
import assert from 'node:assert/strict';
import { annualBill, fyMonths, fyOf, isFy, monthSpan, rupeeTick, rupeeTicks, spendOf, summariseYear, yearsOf, type AnnualBill, type AnnualBillIn } from '../lib/annual.ts';
import type { BillSavings } from '../lib/bill-savings.ts';

test('fyOf and fyMonths: April starts the year, March ends it', () => {
  assert.equal(fyOf('2026-04'), '2026-27');
  assert.equal(fyOf('2027-03'), '2026-27');
  assert.equal(fyOf('2026-03'), '2025-26');
  assert.equal(fyOf('1999-12'), '1999-00');
  const m = fyMonths('2026-27');
  assert.equal(m.length, 12);
  assert.equal(m[0], '2026-04');
  assert.equal(m[8], '2026-12');
  assert.equal(m[11], '2027-03');
  assert.ok(isFy('2026-27') && isFy('1999-00'));
  assert.ok(!isFy('2026-28') && !isFy('2026') && !isFy(undefined));
  assert.deepEqual(yearsOf(['2026-03', '2026-04', '2026-11', '2025-12']), ['2026-27', '2025-26']);
  assert.equal(monthSpan('2026-04', '2026-11'), 'Apr – Nov 2026');
  assert.equal(monthSpan('2026-12', '2027-03'), 'Dec 2026 – Mar 2027');
  assert.equal(monthSpan('2026-04', '2026-04'), 'Apr 2026');
});

const header = {
  line_loss_pct: 4, power_factor: 0.98, fppa_pct: -2, ed_pct: 7.5, rebate_pct: 1,
  energy_rs: 1_000_000, fixed_rs: 200_000, minimum_rs: 0, excess_demand_rs: 0, low_pf_rs: 0,
  ed_rs: 88_200, fppa_rs: -24_000, rebate_rs: 11_760, lpsc_rs: 5_000, arrear_rs: 9_99_999, net_payable_rs: 20_00_000,
  billable_demand_kva: 1000, fixed_rate_per_kva: 200,
};
const savings = (allGrid: number, iexRs: number, solarRs: number, actual: number): BillSavings => ({
  allGrid: { totalRs: allGrid }, iex: { settledKwh: 50_000, totalRs: iexRs, costRs: iexRs, cssRs: 0 },
  solar: { settledKwh: 40_000, costRs: solarRs, generationKwh: 0, generationRs: 0, wheelingRs: 0, stuRs: 0 },
  savingsRs: allGrid - actual - iexRs - solarRs,
} as unknown as BillSavings);
const input = (month: string, over: Partial<AnnualBillIn> & { kind?: 'oa_adjustment' | 'other'; status?: 'read' | 'needs_review' } = {}): AnnualBillIn => ({
  reading: { ...header, consumption_month: month, kind: over.kind ?? 'oa_adjustment', status: over.status ?? 'read' },
  tod: [{ tod: 1, hours: '05 to 11', consumption_kvah: 100_000, billable_kvah: 60_000 } as never,
    { tod: 2, hours: '11 to 17', consumption_kvah: 50_000, billable_kvah: 40_000 } as never],
  savings: over.savings === undefined ? savings(16_00_000, 2_00_000, 1_50_000, 12_64_200) : over.savings,
  noUpsldc: over.noUpsldc ?? false,
});

test('annualBill: the bill as printed, arrears and late payment left out', () => {
  const b = annualBill(input('2026-04'));
  // 10,00,000 + 2,00,000 − 24,000 + 88,200
  assert.equal(b.charges.totalRs, 12_64_200);
  assert.equal(b.charges.rebateRs, 11_760);
  assert.equal(b.consumptionKvah, 150_000);
  assert.equal(b.gridKvah, 100_000);
  assert.equal(spendOf(b), 12_64_200 + 2_00_000 + 1_50_000);
  assert.equal(b.savingsRs, 16_00_000 - 16_14_200);
});

test('summariseYear: missing, not-yet, other and needs-review bills', () => {
  const bills: AnnualBill[] = [
    annualBill(input('2026-04')),
    annualBill(input('2026-05', { status: 'needs_review', savings: savings(20_00_000, 3_00_000, 1_00_000, 12_64_200) })),
    // June: no bill. July: not an OA adjustment bill. August: no UPSLDC account
    annualBill(input('2026-07', { kind: 'other', savings: null })),
    annualBill(input('2026-08', { savings: null, noUpsldc: true })),
    // October: read, but its energy charge wasn't: shown and left out of the totals
    annualBill({ ...input('2026-10', { kind: 'other', savings: null }), reading: { ...input('2026-10').reading, kind: 'other', energy_rs: null } }),
  ];
  const s = summariseYear('2026-27', bills, '2026-12-29');
  assert.equal(s.months.length, 12);
  assert.equal(s.bills.length, 4);
  assert.deepEqual(s.missing, ['2026-06', '2026-09']);
  assert.deepEqual(s.incomplete, ['2026-10']);
  assert.ok(s.months[6]!.bill?.incomplete);
  assert.equal(s.consumptionBills, 4);
  const nov = s.months[7]!, dec = s.months[8]!, jan = s.months[9]!;
  assert.ok(!nov.bill && nov.state === 'due' && nov.dueIn === '2026-12');
  assert.ok(!dec.bill && dec.state === 'due' && dec.dueIn === '2027-01');
  assert.ok(!jan.bill && jan.state === 'future');
  assert.deepEqual(s.notBilled, { from: '2026-11', to: '2027-03' });
  assert.deepEqual(s.needsReview, ['2026-05']);
  assert.deepEqual(s.unpriced, ['2026-08']);
  assert.equal(s.charges.totalRs, 4 * 12_64_200);
  assert.equal(s.consumptionKvah, 600_000);
  assert.equal(s.gridKvah, 400_000);
  assert.ok(Math.abs(s.oaShare! - 1 / 3) < 1e-9);
  assert.deepEqual(s.iex, { kwh: 100_000, rs: 5_00_000 });
  assert.deepEqual(s.solar, { kwh: 80_000, rs: 2_50_000 });
  assert.equal(s.spendRs, 4 * 12_64_200 + 5_00_000 + 2_50_000);
  // the average leaves out August, whose IEX and solar aren't priced
  assert.ok(Math.abs(s.avgCost! - (3 * 12_64_200 + 5_00_000 + 2_50_000) / 450_000) < 1e-9);
  assert.equal(s.savings!.bills, 2);
  assert.equal(s.savings!.allGridRs, 36_00_000);
  assert.equal(s.savings!.savingsRs, 36_00_000 - (2 * 12_64_200 + 5_00_000 + 2_50_000));
  assert.ok(Math.abs(s.savings!.pct! - s.savings!.savingsRs / 36_00_000) < 1e-12);
  assert.deepEqual(s.fppa, { min: -2, max: -2 });
  assert.equal(s.edPct, 7.5);
  assert.deepEqual(s.fixedBasis, { kva: 1000, rate: 200, bills: 4 });
});

test('summariseYear: a year with no bills', () => {
  const s = summariseYear('2025-26', [], '2026-12-29');
  assert.equal(s.bills.length, 0);
  assert.equal(s.span, null);
  assert.equal(s.savings, null);
  assert.equal(s.avgCost, null);
  assert.equal(s.missing.length, 12);
});

test('rupee ticks', () => {
  const t = rupeeTicks([78_21_909, 1_21_56_838]);
  assert.ok(t[0]! <= 78_21_909 && t[t.length - 1]! >= 1_21_56_838);
  assert.ok(t.length <= 7);
  assert.equal(rupeeTick(60_00_000), '₹60 L');
  assert.equal(rupeeTick(1_00_00_000), '₹1.0 Cr');
  assert.equal(rupeeTick(1_25_00_000), '₹1.25 Cr');
  assert.equal(rupeeTick(50_000), '₹50k');
});
