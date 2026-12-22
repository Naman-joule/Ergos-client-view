import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workingText, calculateBill, type BillCalcReading, type BillCalcTod } from '../lib/bill-calc.ts';

// Haldiram A65, April 2026 consumption (bill 112630000526, dated 7 May 2026), as printed.
const header: BillCalcReading = {
  line_loss_pct: 3, power_factor: 0.998, fppa_pct: -1.52, ed_pct: 7.5, rebate_pct: 1,
  billable_demand_kva: 3750, fixed_rate_per_kva: 290,
  energy_rs: 6030391.99, fixed_rs: 1087500, minimum_rs: 0, excess_demand_rs: 0, low_pf_rs: 0, ed_rs: 525727.5, lpsc_rs: 0,
  current_bill_rs: 7643619.49, fppa_rs: -108191.96, arrear_rs: 0, rebate_rs: 70097, net_payable_rs: 7535427.53,
};
const slot = (tod: number, hours: string, prev: number, cons: number, oa: number, kwh: number, kvah: number, billable: number,
  slab: number, rate: number, amount: number): BillCalcTod => ({
  tod, hours, prev_kvah: prev, consumption_kvah: cons, oa_periphery_kwh: oa, available_kwh: kwh, available_kvah: kvah,
  extra_prev_kvah: 0, adjusted_kvah: kvah, billable_kvah: billable, slab_pct: slab, rate, amount_rs: amount,
});
const tod: BillCalcTod[] = [
  slot(1, '05 to 11', 212900, 210100, 143806.906, 139492.699, 139772.243, 70327.757, -15, 5.78, 406494.43),
  slot(2, '11 to 17', 627400, 595700, 281230.727, 272793.805, 273340.486, 322359.514, 0, 6.8, 2192044.69),
  slot(3, '17 to 23', 286800, 278700, 31102.758, 30169.675, 30230.136, 248469.864, 15, 7.82, 1943034.34),
  slot(4, '23 to 05', 217000, 237200, 18783.08, 18219.588, 18256.1, 218943.9, 0, 6.8, 1488818.52),
];

const lines = (b: ReturnType<typeof calculateBill>) => [
  ...b.slots.flatMap((s) => [s.availableKwh, s.availableKvah, s.adjustedKvah, s.billableKvah, s.rate, s.amount]),
  ...b.charges, ...b.adjustments, ...b.details,
];

test('A65 April 2026: every figure that can be worked out matches the bill', () => {
  const b = calculateBill(header, tod);
  const off = lines(b).filter((l) => l.status === 'mismatch');
  assert.deepEqual(off.map((l) => `${l.key}: ${l.printed} vs ${l.calc}`), []);
  assert.equal(b.summary.mismatched, 0);
  assert.ok(b.summary.checked >= 30, `checked ${b.summary.checked}`);
  assert.equal(b.totals.billableKvah!.toFixed(3), '860101.035');
  assert.equal(b.utilisationPct!.toFixed(2), '34.34');
  const payable = b.details.find((l) => l.key === 'payable_before_due')!;
  assert.ok(Math.abs(payable.calc! - 7465330.53) < 1, `payable ${payable.calc}`);
});

test('a bill that puts FPPA inside the current bill (Sandila) adds up, with the net payable before or after the rebate', () => {
  // the same figures printed the Sandila way: current bill = charges + FPPA; net payable = current bill − rebate, to the rupee
  const sandila = { ...header, current_bill_rs: 7535427.53, net_payable_rs: 7465331 };
  const b = calculateBill(sandila, tod);
  const byKey = (k: string) => [...b.charges, ...b.details].find((l) => l.key === k)!;
  assert.equal(byKey('current_bill').status, 'match');
  assert.equal(byKey('net_payable').status, 'match');
  assert.equal(b.summary.mismatched, 0);
  assert.ok(Math.abs(byKey('payable_before_due').calc! - 7465331) < 1);
  const before = calculateBill({ ...sandila, net_payable_rs: 7535427.53 }, tod);
  assert.equal(before.summary.mismatched, 0);
  // the A65 layout is unchanged: FPPA added to the net payable
  assert.equal(calculateBill({ ...header, current_bill_rs: 7535427.53 + 50000 }, tod).charges.find((l) => l.key === 'current_bill')!.status, 'mismatch');
});

test('the rate follows from the Normal rate and the ToD %', () => {
  const b = calculateBill(header, tod);
  assert.deepEqual(b.slots.map((s) => s.rate.calc!.toFixed(2)), ['5.78', '6.80', '7.82', '6.80']);
});

test('a wrong billable figure shows on its own line, and the amount checks the billed units × rate', () => {
  const bad = tod.map((t) => (t.tod === 2 ? { ...t, billable_kvah: 322000 } : t));
  const b = calculateBill(header, bad);
  const s2 = b.slots.find((s) => s.tod === 2)!;
  assert.equal(s2.billableKvah.status, 'mismatch');
  assert.equal(s2.amount.status, 'mismatch', '322,000 × 6.80 is not the printed amount');
  assert.equal(b.charges.find((l) => l.key === 'fppa'), undefined);
  assert.equal(b.adjustments.find((l) => l.key === 'fppa')!.status, 'match', 'FPPA takes the printed energy charges');
});

test('a figure with no formula is shown as printed and not checked', () => {
  const b = calculateBill(header, tod);
  for (const key of ['minimum', 'excess_demand', 'low_pf', 'lpsc']) {
    assert.equal(b.charges.find((l) => l.key === key)!.status, 'unchecked', key);
  }
});

test('an estimate prints nothing: each line is the calculated value, marked estimated', () => {
  const est = calculateBill({ ...header, energy_rs: null, ed_rs: null, fppa_rs: null, rebate_rs: null, current_bill_rs: null, net_payable_rs: null },
    tod.map((t) => ({ ...t, available_kwh: null, available_kvah: null, adjusted_kvah: null, billable_kvah: null })), { estimated: true });
  assert.ok(lines(est).every((l) => l.status === 'estimated'));
  assert.ok(lines(est).every((l) => l.printed == null));
  assert.equal(est.summary.checked, 0);
  assert.equal(est.slots[0]!.billableKvah.calc!.toFixed(3), '70327.757');
  assert.ok(Math.abs(est.charges.find((l) => l.key === 'energy')!.calc! - 6030391.99) < 5);
});

// Small slots, by hand. TOD-1: 120 kVAh available against 100 consumed in the OA month → 20 extra purchased, 100 to
// adjust, 90 consumed this month → 10 surplus. TOD-2: 30 available, 80 consumed → 30 of its own.
const small = (adj2: number): BillCalcTod[] => [
  { tod: 1, hours: '05 to 11', prev_kvah: 100, consumption_kvah: 90, oa_periphery_kwh: null, available_kwh: null, available_kvah: 120,
    extra_prev_kvah: 20, adjusted_kvah: 90, billable_kvah: 0, slab_pct: 0, rate: 7, amount_rs: 0 },
  { tod: 2, hours: '11 to 17', prev_kvah: 100, consumption_kvah: 80, oa_periphery_kwh: null, available_kwh: null, available_kvah: 30,
    extra_prev_kvah: 0, adjusted_kvah: adj2, billable_kvah: 80 - adj2, slab_pct: 0, rate: 7, amount_rs: (80 - adj2) * 7 },
];
const plain: BillCalcReading = { ...header, energy_rs: null, fppa_rs: null, ed_rs: null, current_bill_rs: null, net_payable_rs: null, rebate_rs: null };

test('extra purchased OA is what reached the plant beyond the OA month’s consumption, and is not adjusted', () => {
  const b = calculateBill(plain, small(30));
  assert.equal(b.slots[0]!.extraPrevKvah.calc, 20);
  assert.equal(b.slots[0]!.extraPrevKvah.status, 'match');
  assert.equal(b.slots[0]!.toAdjustKvah.calc, 100);
  assert.equal(b.slots[0]!.adjustedKvah.calc, 90);
});

test('a slot may be credited another slot’s surplus, but not more than was left over', () => {
  assert.equal(calculateBill(plain, small(40)).slots[1]!.adjustedKvah.status, 'match', '30 own + 10 surplus');
  assert.equal(calculateBill(plain, small(30)).slots[1]!.adjustedKvah.status, 'match', 'no credit taken');
  assert.equal(calculateBill(plain, small(45)).slots[1]!.adjustedKvah.status, 'mismatch', 'only 10 kVAh was left over');
});

test('the open access behind a slot: IEX, CTU loss, CSS, solar, STU loss and the wheeling loss', () => {
  const oa = [{ tod: 1, iexBoughtKwh: 100_000, iexAfterCtuKwh: 97_000, aKwh: 97_000, solarKwh: 50_000, peripheryKwh: 143_806.906, iexDeliveredKwh: 90_918, cssRs: 44_549.82 }];
  const s1 = calculateBill(header, tod, { oa }).slots[0]!;
  assert.equal(s1.iexKwh.calc, 100_000);
  assert.equal(s1.ctuLossKwh.calc, 3_000);
  assert.equal(s1.solarKwh.calc, 50_000);
  assert.equal(s1.iexDeliveredKwh.calc, 90_918, 'CSS is charged on IEX delivered only, not solar');
  assert.ok(Math.abs(s1.stuLossKwh.calc! - 3_193.094) < 0.001);
  assert.equal(s1.peripheryKwh.status, 'match', 'the bill’s periphery agrees with UPSLDC’s account');
  assert.equal(s1.iexAfterCtuKwh.calc! + s1.solarKwh.calc! - s1.stuLossKwh.calc!, 143_806.906, 'the row adds up to the periphery');
  const off = calculateBill(header, tod, { oa: [{ ...oa[0]!, peripheryKwh: 120_000 }] });
  assert.equal(off.slots[0]!.peripheryKwh.status, 'mismatch');
  assert.equal(off.slots[0]!.oaAvailableKwh.status, 'mismatch', 'E follows the periphery');
  assert.deepEqual(off.oaCheck, { checked: 1, matched: 0 });
  assert.equal(off.summary.mismatched, 0, 'a periphery gap is counted apart from the bill’s arithmetic');
  assert.ok(Math.abs(s1.wheelingLossKwh.calc! - 4_314.207) < 0.001, '3% of 1,43,806.906');
  // the savings sheet's columns: D = CTU + STU + line loss, E = IEX + solar − D, F = E ÷ PF
  assert.ok(Math.abs(s1.totalLossKwh.calc! - (3_000 + 3_193.094 + 4_314.207)) < 0.001);
  assert.ok(Math.abs(s1.iexKwh.calc! + s1.solarKwh.calc! - s1.totalLossKwh.calc! - s1.oaAvailableKwh.calc!) < 1e-6, 'E = B + C − D');
  assert.ok(Math.abs(s1.oaAvailableKvah.calc! - s1.oaAvailableKwh.calc! / header.power_factor!) < 1e-6, 'F = E ÷ PF');
  assert.equal(s1.oaAvailableKwh.status, 'match');
  assert.equal(workingText(s1.oaAvailableKwh.working!),
    'E = B + C − D: IEX units (B) 1,00,000 kWh, Solar units (C) 50,000 kWh, Total loss (D) 10,507.301 kWh → 1,39,492.699 kWh', 'the hover shows the values used');
  assert.deepEqual(s1.ctuLossKwh.working!.inputs.map((i) => i.value), ['1,00,000 kWh', '97,000 kWh']);
  assert.equal(s1.ctuLossKwh.working!.note, '3% of the IEX units');
  assert.deepEqual(calculateBill(header, tod, { oa }).oaCheck, { checked: 1, matched: 1 });
  assert.equal(calculateBill(header, tod).slots[0]!.iexKwh.calc, null, 'no UPSLDC data, nothing to show');
});
