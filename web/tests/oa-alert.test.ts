import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupOaAlert, unusedOaAlert } from '../lib/oa-alert.ts';
import type { OaBucketsData } from '../lib/queries/settlement.ts';

const close = (a: number, b: number, eps = 0.01) => assert.ok(Math.abs(a - b) <= eps, `${a} vs ${b}`);

const bucket = (tod: number, label: string, left: { iex?: number; bank?: number; solar?: number; overCap?: number } = {}) => ({
  tod, label, name: tod === 3 ? 'Peak' : 'Normal', iexLeftKwh: left.iex ?? 0, bankLeftKwh: left.bank ?? 0, solarLeftKwh: left.solar ?? 0,
  overCapKwh: left.overCap ?? 0,
});
const end = (buckets: ReturnType<typeof bucket>[], over: Partial<OaBucketsData> = {}) => ({
  oaMonth: '2026-11', consumptionMonth: '2026-12', windowsFrom: 'season', source: 'meter', bill: null,
  buckets, total: {}, days: { withData: 29, to: '2026-12-29', partial: true }, day: '2026-12-31',
  projected: { days: 2, basisDays: 29 }, ...over,
}) as unknown as OaBucketsData;

test('A65, 29 December: solar left in 11–17 is to be used over the 2 days left, banked at 8% loss otherwise', () => {
  const a = unusedOaAlert(end([bucket(1, '05:00–11:00'), bucket(2, '11:00–17:00', { solar: 43350 }), bucket(3, '17:00–23:00')]), '2026-12-29', '2026-12-31');
  assert.ok(a);
  assert.equal(a.daysLeft, 2);
  assert.deepEqual(a.windows.map((w) => w.label), ['11:00–17:00']);
  close(a.windows[0]!.perDayKwh, 21675);
  close(a.solarKwh, 43350); close(a.bankOutKwh, 43350 * 0.92); close(a.lapseKwh, 0);
});

test('IEX and banked solar left lapse; OA over the cap and windows under 1 MWh are left out', () => {
  const a = unusedOaAlert(end([bucket(1, '05:00–11:00', { iex: 5000, bank: 2000, overCap: 90000 }), bucket(3, '17:00–23:00', { iex: 900 }),
    bucket(4, '23:00–05:00', { overCap: 50000 })]), '2026-12-29', '2026-12-31');
  assert.ok(a);
  assert.deepEqual(a.windows.map((w) => w.label), ['05:00–11:00']);
  close(a.lapseKwh, 7000); close(a.solarKwh, 0);
  close(a.windows[0]!.perDayKwh, 3500);
});

test('any day of the running month only, with a projection for the days left', () => {
  const e = end([bucket(2, '11:00–17:00', { solar: 43350 })]);
  assert.ok(unusedOaAlert(e, '2026-12-10', '2026-12-31'));               // mid-month too
  assert.equal(unusedOaAlert(e, '2026-12-10', '2026-12-31')!.daysLeft, 21);
  assert.equal(unusedOaAlert(e, '2027-01-02', '2026-12-31'), null);      // a past month
  assert.equal(unusedOaAlert(end([bucket(2, '11:00–17:00', { solar: 43350 })], { projected: null }), '2026-12-29', '2026-12-31'), null);
  assert.equal(unusedOaAlert(end([bucket(2, '11:00–17:00', { solar: 43350 })], { source: 'bill' }), '2026-12-29', '2026-12-31'), null);
  assert.equal(unusedOaAlert(null, '2026-12-29', '2026-12-31'), null);
});

test('on the last day the whole of it is today’s, with nothing projected', () => {
  const a = unusedOaAlert(end([bucket(2, '11:00–17:00', { solar: 6000 })], { projected: null }), '2026-12-31', '2026-12-31');
  assert.ok(a);
  assert.equal(a.daysLeft, 0); close(a.windows[0]!.perDayKwh, 6000);
});

test('group: each plant’s windows added up, with the plants holding it, most first', () => {
  const a = unusedOaAlert(end([bucket(2, '11:00–17:00', { solar: 40000 })]), '2026-12-29', '2026-12-31');
  const b = unusedOaAlert(end([bucket(1, '05:00–11:00', { iex: 3000 }), bucket(2, '11:00–17:00', { solar: 60000 })]), '2026-12-29', '2026-12-31');
  const g = groupOaAlert([{ name: 'A65', alert: a }, { name: 'C3', alert: null }, { name: 'Sandila', alert: b }]);
  assert.ok(g);
  const mid = g.windows.find((w) => w.label === '11:00–17:00')!;
  close(mid.atRiskKwh, 100000); close(mid.perDayKwh, 50000);
  assert.deepEqual(mid.plants!.map((p) => p.name), ['Sandila', 'A65']);
  assert.deepEqual(g.windows.find((w) => w.label === '05:00–11:00')!.plants!.map((p) => p.name), ['Sandila']);
  close(g.lapseKwh, 3000); close(g.solarKwh, 100000);
  assert.equal(groupOaAlert([{ name: 'C3', alert: null }]), null);
});
