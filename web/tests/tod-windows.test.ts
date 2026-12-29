import { test } from 'node:test';
import assert from 'node:assert/strict';
import { billHoursFromTariff, pickBillWindows, windowsFromTariff } from '../lib/oa-buckets.ts';

// state_grid_discom_tariff: a ToD type per 15-minute block (1 = 00:00–00:15), as on file for the plants
const day = (typeOf: (block: number) => string) => Array.from({ length: 96 }, (_, i) => ({ block: i + 1, tod_type: typeOf(i + 1) }));
const winter = day((b) => (b <= 20 ? 'off_peak_1' : b <= 44 ? 'normal_1' : b <= 68 ? 'normal_2' : b <= 92 ? 'peak_1' : 'off_peak_2'));
const summer = day((b) => (b <= 12 ? 'PEAK' : b <= 20 ? 'NORMAL' : b <= 40 ? 'OFFPEAK' : b <= 76 ? 'NORMAL' : 'PEAK'));

test('the tariff’s winter blocks make the winter windows, the off-peak either side of midnight joined', () => {
  assert.deepEqual(windowsFromTariff(winter), [
    { tod: 1, hours: '05 to 11', name: 'Normal' }, { tod: 2, hours: '11 to 17', name: 'Normal' },
    { tod: 3, hours: '17 to 23', name: 'Peak' }, { tod: 4, hours: '23 to 05', name: 'Off-peak' },
  ]);
});

test('the tariff’s summer blocks make the summer windows, the peak across midnight one window', () => {
  assert.deepEqual(windowsFromTariff(summer), [
    { tod: 1, hours: '05 to 10', name: 'Off-peak' }, { tod: 2, hours: '10 to 19', name: 'Normal' },
    { tod: 3, hours: '19 to 03', name: 'Peak' }, { tod: 4, hours: '03 to 05', name: 'Normal' },
  ]);
});

test('a tariff month missing blocks gives no windows', () => {
  assert.equal(windowsFromTariff(winter.slice(1)), null);
  assert.equal(windowsFromTariff([]), null);
});

const rows = (hours: string[]) => hours.map((h, i) => ({ tod: i + 1, hours: h }));
const W = rows(['05 to 11', '11 to 17', '17 to 23', '23 to 05']);
const S = rows(['05 to 10', '10 to 19', '19 to 03', '03 to 05']);

test('a borrowed bill must carry the season’s windows for a UP plant (A12A: October takes January, not February)', () => {
  const usable = [['2026-09', S], ['2026-02', S], ['2026-01', W]] as const;
  assert.equal(pickBillWindows('2026-10', usable, true)?.[0], '2026-01');
  // nothing of the season fits: the caller falls through to UPSLDC's periods or the season's windows
  assert.equal(pickBillWindows('2026-10', [['2026-02', S]], true), null);
});

test('outside UP the latest bill of the season is borrowed as before, and a month’s own bill is always taken', () => {
  const usable = [['2026-02', S], ['2026-01', W]] as const;
  assert.equal(pickBillWindows('2026-10', usable, false)?.[0], '2026-02');
  assert.equal(pickBillWindows('2026-02', usable, true)?.[0], '2026-02');
});

test('a bill printed on the other season’s hours takes the tariff’s hours, its figures staying with their TOD rows', () => {
  // B2, February 2026: summer hours printed, winter slabs (0, 0, +15%, −15%)
  const bill = [
    { tod: 3, hours: '19 to 03', slab_pct: 15, consumption_kvah: 89190 },
    { tod: 1, hours: '05 to 10', slab_pct: 0, consumption_kvah: 105345 },
    { tod: 4, hours: '03 to 05', slab_pct: -15, consumption_kvah: 30045 },
    { tod: 2, hours: '10 to 19', slab_pct: 0, consumption_kvah: 157230 },
  ];
  const fixed = billHoursFromTariff(bill, windowsFromTariff(winter));
  assert.deepEqual(fixed.map((r) => [r.tod, r.hours, r.consumption_kvah]), [
    [1, '05 to 11', 105345], [2, '11 to 17', 157230], [3, '17 to 23', 89190], [4, '23 to 05', 30045],
  ]);
  // no tariff, or a different number of windows: the rows as they were
  assert.deepEqual(billHoursFromTariff(bill, null).map((r) => r.hours), bill.map((r) => r.hours));
  assert.deepEqual(billHoursFromTariff(bill.slice(0, 3), windowsFromTariff(winter)).map((r) => r.hours), ['19 to 03', '05 to 10', '03 to 05']);
});
