import { test } from 'node:test';
import assert from 'node:assert/strict';
import { auditBill, auditSummary, type AuditReading } from '../lib/bill-audit.ts';
import type { BillSlot, BillTodIn } from '../lib/bill-savings.ts';

// A small bill worked out by hand: energy 10,000; FPPA 10% of 10,000 = 1,000; ED 7.5% of 11,000 = 825;
// the current bill is 11,825. The printed rebate of 118.25 is wrong: 1% of 11,000 is 110.
const header: AuditReading = {
  line_loss_pct: null, power_factor: null, fppa_pct: 10, ed_pct: 7.5, rebate_pct: 1,
  billable_demand_kva: null, fixed_rate_per_kva: null,
  energy_rs: 10000, fixed_rs: 0, minimum_rs: 0, excess_demand_rs: 0, low_pf_rs: 0, ed_rs: 825, lpsc_rs: 0,
  current_bill_rs: 10825, fppa_rs: 1000, arrear_rs: 0, rebate_rs: 118.25, net_payable_rs: 11825,
};

const tod: BillTodIn[] = [
  { tod: 1, hours: '05 to 11', consumption_kvah: 500, oa_periphery_kwh: null, available_kvah: null, extra_prev_kvah: null,
    adjusted_kvah: null, billable_kvah: 400, slab_pct: null, rate: 6.8, amount_rs: 2720 },
];

const slots = [{
  tod: 1, consumptionKvah: 500, gridKvah: 400, rate: 6.8, gridRs: 2720,
} as unknown as BillSlot];

test('charges the app can work out match the printed figures', () => {
  const rows = auditBill(header, [], null);
  const byKey = Object.fromEntries(rows.map((r) => [r.key, r]));
  assert.equal(byKey.fppa!.status, 'match');
  assert.equal(byKey.ed!.status, 'match');
  assert.equal(byKey.current_bill!.status, 'match');
  assert.equal(byKey.net_payable!.status, 'match');
});

test('a printed rebate that does not follow from the bill is a mismatch', () => {
  const rebate = auditBill(header, [], null).find((r) => r.key === 'rebate')!;
  assert.equal(rebate.status, 'mismatch');
  assert.equal(rebate.app, 110);
  assert.equal(rebate.printed, 118.25);
});

test('figures with no formula in the app are unchecked, not matched', () => {
  const rows = auditBill(header, [], null);
  for (const key of ['minimum', 'excess_demand', 'low_pf', 'lpsc', 'arrear']) {
    assert.equal(rows.find((r) => r.key === key)!.status, 'unchecked', key);
  }
});

test('a ToD slot is checked against the app’s own slot figures', () => {
  const rows = auditBill(header, tod, slots);
  const byKey = Object.fromEntries(rows.map((r) => [r.key, r]));
  assert.equal(byKey['tod.1.consumption_kvah']!.status, 'match');
  assert.equal(byKey['tod.1.billable_kvah']!.status, 'match');
  assert.equal(byKey['tod.1.amount']!.status, 'match');
  assert.equal(byKey['tod.1.rate']!.status, 'unchecked');
});

test('the summary counts matches and mismatches, leaving out unchecked figures', () => {
  const s = auditSummary(auditBill(header, tod, slots));
  assert.equal(s.checked, s.matched + s.mismatched);
  assert.ok(s.mismatched >= 1, 'the rebate is a mismatch');
});
