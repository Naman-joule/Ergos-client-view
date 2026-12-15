import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blockRows } from '../lib/block-rows.ts';

const windows = [{ slot: '05:00–11:00', name: 'Normal', blocks: Array.from({ length: 24 }, (_, i) => i + 21) }];
const day = (v: number | null) => new Array<number | null>(96).fill(v);

test('OA month and consumption month sit side by side with their own dates, unsettled', () => {
  const rows = blockRows({ bill: '2026-12', today: '2026-12-15', windows,
    iex: new Map([['2026-11-01', day(100)]]), solar: new Map([['2026-11-01', day(50)]]), meter: new Map([['2026-12-01', day(30)]]) });
  assert.equal(rows.length, 30 * 96);                       // December has run to the 15th; November is whole
  assert.deepEqual(rows[0], { block: 1, window: null, tod: null, oaDate: '2026-11-01', iexKwh: 100, solarKwh: 50, consumptionDate: '2026-12-01', consumptionKwh: 30 });
  assert.equal(rows[20]!.window, '05:00–11:00'); assert.equal(rows[43]!.window, '05:00–11:00'); assert.equal(rows[44]!.window, null);
  const d20 = rows[19 * 96]!;
  assert.equal(d20.oaDate, '2026-11-20'); assert.equal(d20.consumptionDate, null); assert.equal(d20.consumptionKwh, null);
});

test('months of different lengths: the shorter one is blank past its end; no reading is blank, no trade is 0', () => {
  const rows = blockRows({ bill: '2026-03', today: '2026-12-15', windows: [], iex: new Map(), solar: new Map(), meter: new Map() });
  assert.equal(rows.length, 31 * 96);
  assert.equal(rows[0]!.iexKwh, 0); assert.equal(rows[0]!.solarKwh, null); assert.equal(rows[0]!.consumptionKwh, null);
  assert.equal(rows[28 * 96]!.oaDate, null); assert.equal(rows[28 * 96]!.iexKwh, null); assert.equal(rows[28 * 96]!.consumptionDate, '2026-03-29');
});
