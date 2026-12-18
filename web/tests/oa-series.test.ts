import { test } from 'node:test';
import assert from 'node:assert/strict';
import { oaSeriesStep, type OaSeries, type OaSeriesMonth } from '../lib/oa-series.ts';

// December 2026 metered on days 1–15 (today is the 15th): 24 blocks of 10 kWh a day in the 05–11 window (blocks 21–44).
const WINDOW_BLOCKS = Array.from({ length: 24 }, (_, i) => 21 + i);
const dayRow = () => {
  const row = new Array<number>(96).fill(0);
  for (const b of WINDOW_BLOCKS) row[b - 1] = 10;
  return row;
};
const dates = Array.from({ length: 15 }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`);

const thisMonth: OaSeriesMonth = {
  consumptionMonth: '2026-12', oaMonth: '2026-11', windowsFrom: 'oa', source: 'meter',
  windows: [{ tod: 1, hours: '05 to 11' }],
  rows: [{ time_period: '5 hrs to 11 hrs', inter_state_schedule_mwh: 1000, intra_state_share_mwh: 0 }],
  names: Array(96).fill('Normal'),
};
const nextMonth: OaSeriesMonth = { ...thisMonth, consumptionMonth: '2027-01', oaMonth: '2026-12', source: 'forecast' };
const series: OaSeries = {
  today: '2026-12-15', todayIdx: 14, partial: true, meterDates: dates, meterDaily: dates.map(dayRow),
  thisMonth, nextMonth, nextDays: 31,
};

test('start step has full upper buckets and zero consumption in lower buckets', () => {
  const start = oaSeriesStep(series, 'start=2026-12')!;
  assert.equal(start.total.demandKwh, 0);
  assert.equal(start.total.usedKwh, 0);
  assert.equal(start.total.leftKwh, start.total.deliveredKwh);
  assert.equal(start.days.withData, 0);
  assert.equal(start.projected, null);
  assert.equal(oaSeriesStep(series, 'start=2026-11'), null);
});

test('a day up to today is the metered month to date as it stood on that day', () => {
  const s = oaSeriesStep(series, 'day=2026-12-01')!;
  assert.equal(s.buckets[0]!.demandKwh, 240);                // one day
  assert.equal(s.days.withData, 1);
  assert.equal(s.projected, null);
  assert.equal(s.day, '2026-12-01');
});

test('a day after today is metered to today, then projected at the daily average for each day ahead', () => {
  const s = oaSeriesStep(series, 'day=2026-12-22')!;
  assert.equal(s.buckets[0]!.demandKwh, 15 * 240 + 7 * 240); // 15 metered days, 7 projected at 240 kWh a day
  assert.deepEqual(s.projected, { days: 7, basisDays: 15 });
  assert.equal(s.days.withData, 15);
  assert.equal(s.days.to, '2026-12-15');
});

test('next month is projected from the current month’s daily average over its full length', () => {
  const s = oaSeriesStep(series, 'month=2027-01')!;
  assert.equal(s.consumptionMonth, '2027-01');
  assert.equal(s.oaMonth, '2026-12');
  assert.equal(s.source, 'forecast');
  assert.equal(s.buckets[0]!.demandKwh, 31 * 240);
  assert.deepEqual(s.projected, { days: 31, basisDays: 15 });
});

test('without meter data nothing is projected, and a step with no OA rows has no figures', () => {
  const none: OaSeries = { ...series, meterDates: [], meterDaily: [] };
  const s = oaSeriesStep(none, 'day=2026-12-22')!;
  assert.equal(s.buckets[0]!.demandKwh, 0);
  assert.equal(s.projected, null);
  assert.equal(oaSeriesStep({ ...series, nextMonth: { ...nextMonth, rows: [] } }, 'month=2027-01'), null);
  assert.equal(oaSeriesStep(series, 'day=2027-01-01'), null);   // not a day of the current month
  assert.equal(oaSeriesStep({ ...series, nextMonth: null }, 'month=2027-01'), null);
});

test('a past month series has no next-month forecast and no projection across its days', () => {
  const novDates = Array.from({ length: 30 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`);
  const novSeries: OaSeries = {
    today: '2026-11-30', todayIdx: 29, partial: false,
    meterDates: novDates, meterDaily: novDates.map(dayRow),
    thisMonth: { ...thisMonth, consumptionMonth: '2026-11', oaMonth: '2026-10' },
    nextMonth: null, nextDays: 0,
  };
  const end = oaSeriesStep(novSeries, 'day=2026-11-30')!;
  assert.equal(end.buckets[0]!.demandKwh, 30 * 240);
  assert.equal(end.days.partial, false);
  assert.equal(end.projected, null);
  assert.equal(oaSeriesStep(novSeries, 'month=2026-12'), null);
});

test('a future (next) month series projects each day from the current month daily average', () => {
  const janSeries: OaSeries = {
    today: '2026-12-15', todayIdx: -1, partial: true,
    meterDates: dates, meterDaily: dates.map(dayRow),
    thisMonth: { ...nextMonth },
    nextMonth: null, nextDays: 0,
  };
  const mid = oaSeriesStep(janSeries, 'day=2027-01-10')!;
  assert.equal(mid.buckets[0]!.demandKwh, 10 * 240);
  assert.deepEqual(mid.projected, { days: 10, basisDays: 15 });
  const end = oaSeriesStep(janSeries, 'day=2027-01-31')!;
  assert.equal(end.buckets[0]!.demandKwh, 31 * 240);
  assert.deepEqual(end.projected, { days: 31, basisDays: 15 });
  const start = oaSeriesStep(janSeries, 'start=2027-01')!;
  assert.equal(start.total.demandKwh, 0);
});
