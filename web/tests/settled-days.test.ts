import { test } from 'node:test';
import assert from 'node:assert/strict';
import { settleDays } from '../lib/settled-days.ts';
import { todSettlement } from '../lib/settled.ts';

const close = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);
const sum = (xs: (number | null)[]) => xs.reduce<number>((a, v) => a + (v ?? 0), 0);
const blocks = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

// two slots: off-peak blocks 1–40, normal blocks 41–96
const periods = [
  { blocks: blocks(1, 40), slot: 'off-peak', iexKwh: 3000, solarKwh: 0 },
  { blocks: blocks(41, 96), slot: 'normal', iexKwh: 6000, solarKwh: 4500 },
];
const day = (offPeak: number, normal: number) => Array.from({ length: 96 }, (_, i) => (i < 40 ? offPeak / 40 : normal / 56));

test('a whole month adds up to the slot netting, however the days vary', () => {
  const meter = new Map<string, number[]>();
  for (let d = 1; d <= 30; d++) meter.set(`2026-11-${String(d).padStart(2, '0')}`, day(d % 3 ? 120 : 60, d % 2 ? 500 : 250));
  const rows = settleDays({ month: '2026-11', meter, periods, throughDay: '2026-11-30' });
  assert.equal(rows.length, 30);
  const off = [...meter.values()].reduce((a, b) => a + b.slice(0, 40).reduce((x, y) => x + y, 0), 0);
  const nor = [...meter.values()].reduce((a, b) => a + b.slice(40).reduce((x, y) => x + y, 0), 0);
  close(sum(rows.map((r) => r.consumptionKwh)), off + nor);
  close(sum(rows.map((r) => r.iexKwh)), 9000);
  close(sum(rows.map((r) => r.solarKwh)), 4500);
  close(sum(rows.map((r) => r.gridKwh)), Math.max(0, off - 3000) + Math.max(0, nor - 10500));
  close(sum(rows.map((r) => r.excessIexKwh)) + sum(rows.map((r) => r.excessSolarKwh)), Math.max(0, 3000 - off) + Math.max(0, 10500 - nor));
  assert.ok(rows.every((r) => r.gridKwh! >= 0 && r.excessIexKwh! >= 0 && r.excessSolarKwh! >= 0));
});

test('matches todSettlement for the month (the bill)', () => {
  const rowsIn = [
    { time_period: '0 hrs to 10 hrs', inter_state_schedule_mwh: 3.4, intra_state_share_mwh: 0, total_share_mwh: 3.4 },
    { time_period: '10 hrs to 24 hrs', inter_state_schedule_mwh: 7, intra_state_share_mwh: 5, total_share_mwh: 12 },
  ];
  const tariff = Array.from({ length: 96 }, (_, i) => ({ block: i + 1, tod: i < 40 ? 'Off Peak' : 'Normal', baseRate: 7 }));
  const meter = new Map<string, number[]>();
  for (let d = 1; d <= 30; d++) meter.set(`2026-11-${String(d).padStart(2, '0')}`, day(150 + d, 300 + 7 * d));
  const demandByBlock = Array.from({ length: 96 }, (_, i) => [...meter.values()].reduce((a, b) => a + b[i]!, 0));
  const s = todSettlement({ rows: rowsIn, demandByBlock, tariff });
  const rows = settleDays({ month: '2026-11', meter, periods: s.periods, throughDay: '2026-11-30' });
  close(sum(rows.map((r) => r.gridKwh)), s.total.gridKwh, 1e-4);
  close(sum(rows.map((r) => r.excessIexKwh)), s.total.excessIexKwh, 1e-4);
  close(sum(rows.map((r) => r.excessSolarKwh)), s.total.excessSolarKwh, 1e-4);
  close(sum(rows.map((r) => r.iexKwh)) + sum(rows.map((r) => r.solarKwh)), s.total.settledKwh, 1e-4);
});

test('a surplus in one slot never covers another slot\'s grid', () => {
  const meter = new Map([['2026-11-01', day(0, 2000)]]);
  const rows = settleDays({ month: '2026-11', meter, periods, throughDay: '2026-11-01' });
  // per day: off-peak settles 100 against 0 (excess), normal 350 against 2000 (grid)
  close(rows[0]!.gridKwh!, 2000 - 350);
  close(rows[0]!.excessIexKwh!, 100);
});

test('a month still running nets the days so far, settled pro-rated', () => {
  const meter = new Map([['2026-12-01', day(100, 350)], ['2026-12-02', day(100, 350)]]);
  const rows = settleDays({ month: '2026-12', meter, periods, throughDay: '2026-12-02' });
  assert.equal(rows.length, 2);
  close(rows[0]!.iexKwh!, 9000 / 31);
  close(sum(rows.map((r) => r.gridKwh)), 2 * (100 - 3000 / 31) + 2 * Math.max(0, 350 - 10500 / 31));
});

test('no account: consumption only; no readings: consumption null', () => {
  const meter = new Map([['2026-11-02', day(10, 20)]]);
  const rows = settleDays({ month: '2026-11', meter, periods: null, throughDay: '2026-11-03' });
  assert.deepEqual(rows.map((r) => (r.consumptionKwh == null ? null : Math.round(r.consumptionKwh))), [null, 30, null]);
  assert.ok(rows.every((r) => r.iexKwh === null && r.gridKwh === null));
  assert.deepEqual(settleDays({ month: '2026-11', meter, periods, throughDay: null }), []);
});
