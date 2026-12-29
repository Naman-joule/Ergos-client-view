import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sumLine, sumRecord, sumSlot } from '../lib/oa-sum.ts';
import type { CalcLine, CalcSlot } from '../lib/bill-calc.ts';

const line = (key: string, v: number | null, printed: number | null = null, unit: CalcLine['unit'] = 'kwh'): CalcLine =>
  ({ key, label: key, unit, printed, calc: v, status: 'unchecked', formula: '' });

test('a figure across plants is the sum of their shown values', () => {
  const s = sumLine([line('a', 10), line('a', 5, 7)]); // the second plant prints 7: that's what its bill shows
  assert.equal(s.calc, 17);
  assert.equal(s.printed, null);
});

test('a figure any plant lacks is null, not a partial sum', () => {
  assert.equal(sumLine([line('a', 10), line('a', null)]).calc, null);
});

test('sumRecord adds the line fields and keeps the rest from the first plant', () => {
  const r = sumRecord([{ name: 'x', a: line('a', 1), b: line('b', 2) }, { name: 'y', a: line('a', 3), b: line('b', 4) }]);
  assert.equal(r.name, 'x');
  assert.equal(r.a.calc, 4);
  assert.equal(r.b.calc, 6);
});

test('a slot across plants: the tariff is the weighted rate, the ToD % is not added', () => {
  const mk = (amount: number, billable: number): CalcSlot => ({
    tod: 1, label: 'TOD-1',
    amount: line('amount', amount, null, 'rs'),
    billableKvah: line('billable', billable, null, 'kvah'),
    rate: line('rate', 6.8, null, 'rate'),
    slabPct: line('slab', 0, null, 'pct'),
  } as unknown as CalcSlot);
  const s = sumSlot([mk(1000, 100), mk(3000, 300)]);
  assert.equal(s.amount.calc, 4000);
  assert.equal(s.billableKvah.calc, 400);
  assert.equal(s.rate.calc, 10); // 4000 ÷ 400, not 6.8 + 6.8
  assert.equal(s.slabPct.calc, null);
  assert.equal(s.label, 'TOD-1');
});
