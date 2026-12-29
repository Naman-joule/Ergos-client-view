import { test } from 'node:test';
import assert from 'node:assert/strict';
import { anchorKey, groupStep, groupSummary, sumBuckets } from '../lib/group-overview.ts';
import { oaSeriesStep, type OaSeries, type OaSeriesMonth } from '../lib/oa-series.ts';

// November 2026, ended (the series' "today" is its last day). Two winter windows used: 05–11 (blocks 21–44) and
// 17–23 (blocks 69–92). Plant A has solar in the morning only; plant B has IEX in both windows.
const days = Array.from({ length: 30 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`);
const rowWith = (perBlock: Record<number, number>) => {
  const r = new Array<number>(96).fill(0);
  for (const [b, v] of Object.entries(perBlock)) r[Number(b) - 1] = v;
  return r;
};
const fill = (from: number, to: number, kwh: number) => Object.fromEntries(Array.from({ length: to - from + 1 }, (_, i) => [from + i, kwh]));

const month = (rows: OaSeriesMonth['rows'], windows = [{ tod: 1, hours: '05 to 11' }, { tod: 2, hours: '11 to 17' }, { tod: 3, hours: '17 to 23' }, { tod: 4, hours: '23 to 05' }]): OaSeriesMonth => ({
  consumptionMonth: '2026-11', oaMonth: '2026-10', windowsFrom: 'season', source: 'meter', windows, rows,
  names: Array(96).fill('Normal'),
});
const series = (thisMonth: OaSeriesMonth, daily: number[]): OaSeries => ({
  today: '2026-11-30', todayIdx: 29, partial: false, meterDates: days, meterDaily: days.map(() => daily),
  thisMonth, nextMonth: null, nextDays: 0,
});

// A: 10 kWh a block in 05–11 and 17–23 (7.2 MWh a window over the month); 20 MWh of solar in 05–11 (excess left)
const A = series(month([
  { time_period: '5 hrs to 11 hrs', inter_state_schedule_mwh: 0, intra_state_share_mwh: 20 },
]), rowWith({ ...fill(21, 44, 10), ...fill(69, 92, 10) }));
// B: 5 kWh a block in both windows (3.6 MWh each); 1 MWh of IEX in each
const B = series(month([
  { time_period: '5 hrs to 11 hrs', inter_state_schedule_mwh: 1, intra_state_share_mwh: 0 },
  { time_period: '17 hrs to 23 hrs', inter_state_schedule_mwh: 1, intra_state_share_mwh: 0 },
]), rowWith({ ...fill(21, 44, 5), ...fill(69, 92, 5) }));

const KEY = 'day=2026-11-30';
const near = (a: number, b: number, msg?: string) => assert.ok(Math.abs(a - b) < 1e-6, `${msg ?? ''} ${a} ≠ ${b}`);

test('the group buckets are the plants’ buckets added up, window by window', () => {
  const a = oaSeriesStep(A, KEY)!, b = oaSeriesStep(B, KEY)!;
  const g = sumBuckets([a, b])!;
  assert.equal(g.plants, 2);
  assert.equal(g.mixedWindows, false);
  for (const w of g.buckets) {
    const pa = a.buckets.find((x) => x.label === w.label)!, pb = b.buckets.find((x) => x.label === w.label)!;
    for (const k of ['deliveredKwh', 'demandKwh', 'iexUsedKwh', 'solarUsedKwh', 'iexLeftKwh', 'solarLeftKwh', 'gridKwh'] as const) {
      near(w[k], pa[k] + pb[k], `${w.label} ${k}`);
    }
  }
  for (const k of ['deliveredKwh', 'demandKwh', 'usedKwh', 'leftKwh', 'gridKwh'] as const) near(g.total[k], a.total[k] + b.total[k], k);
  assert.deepEqual(g.buckets.map((w) => w.label), a.buckets.map((w) => w.label));
});

test('one plant’s unused OA never covers another plant’s grid', () => {
  const g = groupStep([A, B], KEY)!;
  const morning = g.buckets.find((w) => w.label === '05:00–11:00')!;
  // A's solar more than covers A's own morning, so A leaves solar unused; B still draws its morning gap from the grid
  const b = oaSeriesStep(B, KEY)!.buckets.find((w) => w.label === '05:00–11:00')!;
  assert.ok(morning.solarLeftKwh > 0);
  assert.ok(b.gridKwh > 0);
  near(morning.gridKwh, b.gridKwh, 'only B draws from the grid in the morning');
});

test('plants with different windows are kept apart, and flagged', () => {
  const C = series(month([{ time_period: '5 hrs to 10 hrs', inter_state_schedule_mwh: 1, intra_state_share_mwh: 0 }],
    [{ tod: 1, hours: '05 to 10' }, { tod: 2, hours: '10 to 19' }, { tod: 3, hours: '19 to 03' }, { tod: 4, hours: '03 to 05' }]),
    rowWith(fill(21, 40, 5)));
  const g = groupStep([A, C], KEY)!;
  assert.equal(g.mixedWindows, true);
  assert.ok(g.buckets.some((w) => w.label === '05:00–11:00'));
  assert.ok(g.buckets.some((w) => w.label === '05:00–10:00'));
  // in the day's order from 05:00, and numbered after sorting
  assert.deepEqual(g.buckets.map((w) => w.tod), g.buckets.map((_, i) => i + 1));
  // and added up apart: one set per window set, 4 windows each, the plants' places kept; the sets add up to the group
  assert.equal(g.sets.length, 2);
  assert.deepEqual(g.sets.map((s) => s.buckets.filter((b) => b.tod !== 0).length), [4, 4]);
  assert.deepEqual(g.sets.map((s) => s.plants).flat().sort(), [0, 1]);
  const c = g.sets.find((s) => s.plants[0] === 1)!;
  assert.deepEqual(c.buckets.filter((b) => b.tod !== 0).map((b) => b.label), ['05:00–10:00', '10:00–19:00', '19:00–03:00', '03:00–05:00']);
  for (const k of ['deliveredKwh', 'demandKwh', 'usedKwh', 'gridKwh'] as const) near(g.sets[0]!.total[k] + g.sets[1]!.total[k], g.total[k], k);
});

test('plants on the same windows make one set, equal to the group', () => {
  const g = groupStep([A, null, B], KEY)!;
  assert.equal(g.sets.length, 1);
  assert.deepEqual(g.sets[0]!.plants, [0, 2]);
  assert.deepEqual(g.sets[0]!.buckets.map((b) => b.label), g.buckets.map((b) => b.label));
  near(g.sets[0]!.total.gridKwh, g.total.gridKwh);
});

test('a plant without OA figures counts in consumption, all from the grid, and stays out of the buckets', () => {
  const none = series(month([]), rowWith(fill(21, 44, 2)));
  const s = groupSummary([{ id: 1, name: 'A', series: A }, { id: 2, name: 'B', series: B }, { id: 3, name: 'N', series: none }], KEY);
  const n = s.rows.find((r) => r.id === 3)!;
  assert.equal(n.hasOa, false);
  near(n.demandKwh, 30 * 24 * 2);
  near(n.gridKwh, n.demandKwh);
  assert.equal(s.buckets!.plants, 2);
  near(s.total.demandKwh, s.buckets!.total.demandKwh + n.demandKwh);
  near(s.total.gridKwh, s.buckets!.total.gridKwh + n.gridKwh);
  near(s.total.demandKwh, s.total.usedKwh + s.total.gridKwh);
  // rows biggest first
  assert.deepEqual(s.rows.map((r) => r.id), [1, 2, 3]);
});

test('every slider step adds up the same way, and the last day matches the month-end figures', () => {
  for (const d of ['2026-11-01', '2026-11-15', '2026-11-30']) {
    const g = groupStep([A, B], `day=${d}`)!;
    const sumDemand = oaSeriesStep(A, `day=${d}`)!.total.demandKwh + oaSeriesStep(B, `day=${d}`)!.total.demandKwh;
    near(g.total.demandKwh, sumDemand, d);
  }
  const end = groupSummary([{ id: 1, name: 'A', series: A }, { id: 2, name: 'B', series: B }], anchorKey('2026-11', '2026-12-27'));
  near(end.total.demandKwh, groupStep([A, B], KEY)!.total.demandKwh);
  assert.equal(groupStep([null, undefined], KEY), null);
});

test('the view opens on today in the current month, else the month’s last day', () => {
  assert.equal(anchorKey('2026-12', '2026-12-27'), 'day=2026-12-27');
  assert.equal(anchorKey('2026-11', '2026-12-27'), 'day=2026-11-30');
  assert.equal(anchorKey('2027-01', '2026-12-27'), 'day=2027-01-31');
  assert.equal(anchorKey('2028-02', '2026-12-27'), 'day=2028-02-29');
});
