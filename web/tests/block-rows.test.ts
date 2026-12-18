import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blockLines, type BlockDays } from '../lib/block-rows.ts';

const day = (fill: (b: number) => number | null): (number | null)[] => Array.from({ length: 96 }, (_, i) => fill(i + 1));

test('blockLines: consumption, IEX and solar of the same block, grid per block', () => {
  const meter: BlockDays = new Map([['2026-12-01', day(() => 100)], ['2026-12-02', day((b) => (b === 5 ? null : 100))]]);
  const iex: BlockDays = new Map([['2026-12-01', day((b) => (b <= 4 ? 30 : null))]]);
  const solar: BlockDays[] = [new Map([['2026-12-01', day((b) => (b === 50 ? 120 : 0))], ['2026-12-02', day(() => 0)]])];
  const lines = blockLines({ from: '2026-12-01', to: '2026-12-03', meter, iex, solar, todOf: (_, b) => (b <= 24 ? 'Off-peak' : null),
    until: { date: '2026-12-02', block: 10 } });
  // stops at the block now running; nothing after it
  assert.equal(lines.length, 96 + 10);
  const at = (d: string, b: number) => lines.find((l) => l.date === d && l.block === b)!;
  assert.deepEqual(at('2026-12-01', 1), { date: '2026-12-01', block: 1, tod: 'Off-peak', demandKwh: 100, iexKwh: 30, solarKwh: [0], gridKwh: 70 });
  // no trade is 0 IEX; more solar than demand leaves grid below 0
  assert.equal(at('2026-12-01', 50).iexKwh, 0);
  assert.equal(at("2026-12-01", 50).gridKwh, -20);
  assert.equal(at('2026-12-01', 50).tod, null);
  // no meter reading: no demand, no grid
  assert.equal(at('2026-12-02', 5).demandKwh, null);
  assert.equal(at('2026-12-02', 5).gridKwh, null);
});

test('blockLines: a missing solar reading leaves grid unknown; a plant with no solar has none', () => {
  const meter: BlockDays = new Map([['2026-12-01', day(() => 40)]]);
  const withGap = blockLines({ from: '2026-12-01', to: '2026-12-01', meter, iex: new Map(), solar: [new Map()], todOf: () => null, until: { date: '2026-12-09', block: 1 } });
  assert.equal(withGap.length, 96);
  assert.deepEqual(withGap[0]!.solarKwh, [null]);
  assert.equal(withGap[0]!.gridKwh, null);
  const none = blockLines({ from: '2026-12-01', to: '2026-12-01', meter, iex: new Map(), solar: [], todOf: () => null, until: { date: '2026-12-09', block: 1 } });
  assert.equal(none[0]!.gridKwh, 40);
});
