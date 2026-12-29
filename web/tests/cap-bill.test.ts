import { test } from 'node:test';
import assert from 'node:assert/strict';
import { capBillOf, oaMonthCap } from '../lib/oa-banking.ts';

// C1: the October 2026 bill prints 23 MVAh in 11–17; November's bill restates October there as 531 MVAh
const winter = ['05 to 11', '11 to 17', '17 to 23', '23 to 05'];
const own = { tod: winter.map((hours, i) => ({ hours, consumption_kvah: [211050, 23490, 209970, 953790][i]! })), pf: 0.99 };
const next = { tod: winter.map((hours, i) => ({ hours, prev_kvah: [487440, 531480, 234540, 144840][i]! })), pf: 0.98 };
const windows = winter.map((hours, i) => ({ tod: i + 1, hours }));

test('capBillOf: the next bill’s previous-month column first, at the OA month’s PF', () => {
  const b = capBillOf(next, own)!;
  assert.deepEqual(b.tod.map((t) => t.consumption_kvah), [487440, 531480, 234540, 144840]);
  assert.equal(b.pf, 0.99);
  const cap = oaMonthCap(windows, '2026-10', '2026-12-29', b, null)!;
  assert.ok(Math.abs(cap.get(2)! - 531480 * 0.99) < 1e-6);
});

test('capBillOf: the next bill’s PF when the OA month has no bill', () => {
  assert.equal(capBillOf(next, null)!.pf, 0.98);
});

test('capBillOf: the OA month’s own bill when the next bill lacks the column or is missing', () => {
  const gap = { tod: next.tod.map((t, i) => ({ ...t, prev_kvah: i === 1 ? null : t.prev_kvah })), pf: 0.98 };
  assert.equal(capBillOf(gap, own), own);
  assert.equal(capBillOf(null, own), own);
  assert.equal(capBillOf(null, null), null);
});
