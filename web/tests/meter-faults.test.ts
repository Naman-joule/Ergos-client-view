import { test } from 'node:test';
import assert from 'node:assert/strict';
import { meterFault } from '../lib/meter-faults.ts';
import { billInKwh, oaSeriesStep, type OaSeries } from '../lib/oa-series.ts';
import { groupSummary } from '../lib/group-overview.ts';
import type { OaBucketsData } from '../lib/queries/settlement.ts';

test('A65’s meter fault covers October (from the 26th) on, and no month before or other plant', () => {
  assert.equal(meterFault(7, '2026-09'), null);
  assert.ok(meterFault(7, '2026-10'));
  assert.ok(meterFault(7, '2026-11'));
  assert.equal(meterFault(1, '2026-11'), null);
});

const bucket = (kvah: number) => ({
  tod: 1, label: '05:00–11:00', name: 'Normal', blocks: [21], hours: 0.25, periods: [], iexKwh: 0, solarKwh: kvah, deliveredKwh: kvah,
  demandKwh: kvah * 2, carriedKwh: 0, bankKwh: 0, iexUsedKwh: 0, bankUsedKwh: 0, solarUsedKwh: kvah, usedKwh: kvah,
  iexLeftKwh: 0, bankLeftKwh: 0, solarLeftKwh: 0, leftKwh: 0, bankOutKwh: 0, gridKwh: kvah, usedShare: 1,
  slabPct: 0, capKwh: null as number | null, overCapKwh: 0, movedOutKwh: 0, movedOutIexKwh: 0, movedInKwh: 0, movedInIexKwh: 0, movedInSolarKwh: 0,
});
const bill: OaBucketsData = {
  oaMonth: '2026-10', consumptionMonth: '2026-11', windowsFrom: 'bill', source: 'bill', bill: { no: 'B1', date: null, pf: 0.997 },
  buckets: [bucket(1000)], total: { ...bucket(1000) }, days: { withData: 0, to: null, partial: false }, projected: null, banking: null,
};

test('a bill month in kWh: every energy figure × PF, the whole month covered', () => {
  const k = billInKwh(bill, 0.997);
  assert.equal(k.total.demandKwh, 2000 * 0.997);
  assert.equal(k.buckets[0]!.gridKwh, 1000 * 0.997);
  assert.equal(k.days.withData, 30);
  assert.equal(k.source, 'bill');
});

test('the bill stands in for the meter at the month’s end, and the group row says so', () => {
  const s: OaSeries = {
    today: '2026-11-30', todayIdx: 29, partial: false, meterDates: [], meterDaily: [], nextMonth: null, nextDays: 0,
    thisMonth: { consumptionMonth: '2026-11', oaMonth: '2026-10', windowsFrom: 'season', source: 'meter', windows: [{ tod: 1, hours: '05 to 11' }],
      rows: [{ time_period: '5 hrs to 11 hrs', inter_state_schedule_mwh: 0, intra_state_share_mwh: 1 }], names: Array(96).fill(null) },
    billEnd: billInKwh(bill, 0.997),
  };
  assert.equal(oaSeriesStep(s, 'day=2026-11-30')!.source, 'bill');
  assert.notEqual(oaSeriesStep(s, 'day=2026-11-29')!.source, 'bill');
  const g = groupSummary([{ id: 7, name: 'A65', series: s }], 'day=2026-11-30');
  assert.equal(g.rows[0]!.source, 'bill'); assert.equal(g.rows[0]!.billNo, 'B1');
  assert.equal(g.total.demandKwh, 2000 * 0.997);
});
