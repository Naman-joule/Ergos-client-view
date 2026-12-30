import { test } from 'node:test';
import assert from 'node:assert/strict';
import { oaBucketCost, sumOaCosts, type OaCostsIn } from '../lib/oa-buckets.ts';

const plant = (over: Partial<OaCostsIn> = {}): OaCostsIn => ({
  iexRs: 100, iexKwh: 10, solarRs: 50, solarKwh: 5,
  periods: [{ label: 'Peak', baseKwh: 4, gridRs: 40 }, { label: 'Normal', baseKwh: 6, gridRs: 60 }],
  iexByBlock: [1, 2, 3],
  ...over,
});

test('all plants have costs: the figures add up, a period’s grid cost under its label', () => {
  const sum = sumOaCosts([plant(), plant({ iexRs: 200, iexKwh: 20, periods: [{ label: 'Peak', baseKwh: 1, gridRs: 10 }] })]);
  assert.ok(sum);
  assert.equal(sum.iexRs, 300);
  assert.equal(sum.iexKwh, 30);
  assert.equal(sum.solarRs, 100);
  assert.equal(sum.solarKwh, 10);
  assert.deepEqual(sum.periods, [
    { label: 'Peak', baseKwh: 5, gridRs: 50 },
    { label: 'Normal', baseKwh: 6, gridRs: 60 },
  ]);
  assert.deepEqual(sum.iexByBlock, [2, 4, 6]);
});

test('one plant without its costs: no group rates at all (never a rate from some plants)', () => {
  assert.equal(sumOaCosts([plant(), null]), null);
  assert.equal(sumOaCosts([]), null);
});

test('a grid cost unknown for one plant makes that period’s grid cost unknown', () => {
  const sum = sumOaCosts([plant(), plant({ periods: [{ label: 'Peak', baseKwh: 1, gridRs: null }] })]);
  assert.ok(sum);
  assert.equal(sum.periods.find((p) => p.label === 'Peak')!.gridRs, null);
});

test('the group window’s solar and grid prices are the summed cost over the summed units', () => {
  const sum = sumOaCosts([plant(), plant()])!;
  const bc = oaBucketCost(sum, ['Peak'], { iex: sum.iexKwh, solar: sum.solarKwh });
  assert.equal(bc.solar, 10); // ₹100 solar over 10 kWh
  assert.equal(bc.grid, 10); // Peak: ₹100 grid over 10 kWh base
});
