import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixBillTodHours, oaBuckets, upWindowsFor, windowLabel, windowsFromPeriods } from '../lib/oa-buckets.ts';
import { STU_LOSS, WHEELING_LOSS, todSettlement } from '../lib/settled.ts';

const close = (a: number, b: number, eps = 0.01) => assert.ok(Math.abs(a - b) <= eps, `${a} vs ${b}`);
const K = (1 - STU_LOSS) * (1 - WHEELING_LOSS) * 1000;

// A65's September 2026 account (summer periods) settling October 2026 consumption (winter windows)
const summer = [
  { time_period: '03 hrs to 5 hrs', inter_state_schedule_mwh: 30, intra_state_share_mwh: 0, total_share_mwh: 30, total_share_after_losses_mwh: null, report_version: null },
  { time_period: '5 hrs to 10 hrs', inter_state_schedule_mwh: 50, intra_state_share_mwh: 60, total_share_mwh: 110, total_share_after_losses_mwh: null, report_version: null },
  { time_period: '10 hrs to 19 hrs', inter_state_schedule_mwh: 200, intra_state_share_mwh: 180, total_share_mwh: 380, total_share_after_losses_mwh: null, report_version: null },
  { time_period: '19 hrs to 03 hrs', inter_state_schedule_mwh: 70, intra_state_share_mwh: 0, total_share_mwh: 70, total_share_after_losses_mwh: null, report_version: null },
];
const flat = (kwhPerBlock: number) => new Array<number>(96).fill(kwhPerBlock);

test('windows: labels, the season default and UPSLDC periods in the day\'s order', () => {
  assert.equal(windowLabel('05 to 11'), '05:00–11:00');
  assert.equal(windowLabel('23 to 05'), '23:00–05:00');
  assert.equal(windowLabel('5 hrs to 10 hrs'), '05:00–10:00');
  assert.deepEqual(upWindowsFor('2026-10').map((w) => w.hours), ['05 to 11', '11 to 17', '17 to 23', '23 to 05']);
  assert.deepEqual(upWindowsFor('2026-02').map((w) => w.hours), ['05 to 11', '11 to 17', '17 to 23', '23 to 05']);
  assert.deepEqual(upWindowsFor('2026-03').map((w) => w.hours), ['05 to 10', '10 to 19', '19 to 03', '03 to 05']);
  assert.deepEqual(upWindowsFor('2026-09').map((w) => w.hours), ['05 to 10', '10 to 19', '19 to 03', '03 to 05']);
  assert.deepEqual(windowsFromPeriods(summer.map((r) => r.time_period)).map((w) => w.hours),
    ['5 hrs to 10 hrs', '10 hrs to 19 hrs', '19 hrs to 03 hrs', '03 hrs to 5 hrs']);
});

test('fixBillTodHours: normalizes misprinted winter hours on UP summer bills only', () => {
  const winterRows = [
    { tod: 1, hours: '05 to 11' },
    { tod: 2, hours: '11 to 17' },
    { tod: 3, hours: '17 to 23' },
    { tod: 4, hours: '23 to 05' },
  ];
  assert.deepEqual(fixBillTodHours('2026-08', winterRows, true).map((r) => r.hours),
    ['05 to 10', '10 to 19', '19 to 03', '03 to 05']);
  assert.deepEqual(fixBillTodHours('2026-09', winterRows, true).map((r) => r.hours),
    ['05 to 10', '10 to 19', '19 to 03', '03 to 05']);
  // any printed hours on slots 1–4 of a UP summer bill (blank, or a typo) become the summer windows
  assert.deepEqual(fixBillTodHours('2026-09', [
    { tod: 1, hours: null }, { tod: 2, hours: '10 to 19' }, { tod: 3, hours: '17 to 23' }, { tod: 4, hours: '23 to 05' },
  ], true).map((r) => r.hours), ['05 to 10', '10 to 19', '19 to 03', '03 to 05']);
  // winter month or non-UP plant keeps the hours untouched
  assert.deepEqual(fixBillTodHours('2026-10', winterRows, true).map((r) => r.hours),
    ['05 to 11', '11 to 17', '17 to 23', '23 to 05']);
  assert.deepEqual(fixBillTodHours('2026-08', winterRows, false).map((r) => r.hours),
    ['05 to 11', '11 to 17', '17 to 23', '23 to 05']);
});

test('summer periods pour into the winter window they overlap most; same-season periods one to one', () => {
  const { buckets } = oaBuckets({ windows: upWindowsFor('2026-10'), rows: summer, demandByBlock: flat(0) });
  assert.deepEqual(buckets.map((b) => [b.label, b.periods]), [
    ['05:00–11:00', ['5 hrs to 10 hrs']],
    ['11:00–17:00', ['10 hrs to 19 hrs']],
    ['17:00–23:00', ['19 hrs to 03 hrs']],                // 4 h in 17–23 and 4 h in 23–05: a tie, so where it starts
    ['23:00–05:00', ['03 hrs to 5 hrs']],
  ]);
  const same = oaBuckets({ windows: upWindowsFor('2026-09'), rows: summer, demandByBlock: flat(0) }).buckets;
  assert.deepEqual(same.map((b) => b.periods.length), [1, 1, 1, 1]);
  assert.equal(same.length, 4);
});

test('the drawdown takes IEX first: a bucket with IEX left has used no solar', () => {
  // 05–11 holds 50 MWh IEX and 60 MWh solar after losses; consume 30 000 kWh there (24 blocks)
  const { buckets } = oaBuckets({ windows: upWindowsFor('2026-10'), rows: summer, demandByBlock: flat(30000 / 24) });
  const b = buckets[0]!;
  close(b.iexKwh, 50 * K); close(b.solarKwh, 60 * K);
  close(b.demandKwh, 30000);
  close(b.iexUsedKwh, 30000); close(b.solarUsedKwh, 0);
  close(b.iexLeftKwh, 50 * K - 30000); close(b.solarLeftKwh, 60 * K);
  close(b.gridKwh, 0);
  close(b.usedShare!, 30000 / (110 * K), 1e-9);
});

test('consumption beyond the bucket comes from the grid', () => {
  // 23–05 holds 30 MWh IEX only; consume 50 000 kWh there
  const { buckets } = oaBuckets({ windows: upWindowsFor('2026-10'), rows: summer, demandByBlock: flat(50000 / 24) });
  const b = buckets[3]!;
  close(b.usedKwh, 30 * K); close(b.leftKwh, 0);
  close(b.gridKwh, 50000 - 30 * K);
  close(b.usedShare!, 1, 1e-9);
});

test('a period in no window goes to "Other", so no energy is lost; totals match todSettlement', () => {
  const windows = [{ tod: 1, hours: '05 to 11' }, { tod: 2, hours: '11 to 17' }];
  const { buckets, total } = oaBuckets({ windows, rows: summer, demandByBlock: flat(100) });
  const other = buckets.find((b) => b.tod === 0)!;
  assert.equal(other.label, 'Other');
  assert.deepEqual(other.periods, ['03 hrs to 5 hrs', '19 hrs to 03 hrs']);
  assert.equal(other.blocks.length, 48);                 // 17:00–05:00
  close(total.demandKwh, 9600);

  const ts = todSettlement({ rows: summer, demandByBlock: flat(100), tariff: [] });
  close(total.iexKwh, ts.total.iexKwh); close(total.solarKwh, ts.total.solarKwh);
  close(total.deliveredKwh, ts.total.settledKwh);
  close(total.usedKwh + total.leftKwh, total.deliveredKwh);
  close(total.usedKwh + total.gridKwh, total.demandKwh);
});

test('from a read bill: kVAh as the bill settles them, and the grid left is the bill\'s billable units', async () => {
  const { billBuckets } = await import('../lib/oa-buckets.ts');
  // A65, August 2026 consumption bill and UPSLDC's July 2026 account (as in bill-savings.test.ts)
  const t = (tod: number, hours: string, consumption: number, billable: number) => ({ tod, hours, consumption_kvah: consumption,
    oa_periphery_kwh: null, available_kvah: null, extra_prev_kvah: 0, adjusted_kvah: null, billable_kvah: billable, slab_pct: null, rate: null, amount_rs: null });
  const tod = [t(1, '05 to 11', 228100, 104088.586), t(2, '11 to 17', 635400, 201607.703), t(3, '17 to 23', 288300, 220446.462), t(4, '23 to 05', 255900, 219820.677)];
  const rows = [
    { time_period: '03 hrs to 5 hrs', inter_state_schedule_mwh: 38.34, intra_state_share_mwh: 0 },
    { time_period: '5 hrs to 10 hrs', inter_state_schedule_mwh: 60.85, intra_state_share_mwh: 70.931786 },
    { time_period: '10 hrs to 19 hrs', inter_state_schedule_mwh: 235.1825, intra_state_share_mwh: 225.79058 },
    { time_period: '19 hrs to 03 hrs', inter_state_schedule_mwh: 72.105, intra_state_share_mwh: 0.00014 },
  ];
  const { buckets, total } = billBuckets({ tod, rows, lineLossPct: 3, pf: 0.998 });
  assert.equal(buckets.length, 4);
  for (const [i, b] of buckets.entries()) close(b.gridKwh, tod[i]!.billable_kvah, 1);
  close(total.demandKwh, 228100 + 635400 + 288300 + 255900);
  close(total.usedKwh + total.gridKwh, total.demandKwh);
});

test('the settlement page and the buckets agree: windowSettlement nets in the same windows, two Normal ones apart', async () => {
  const { windowSettlement } = await import('../lib/oa-buckets.ts');
  const windows = [{ tod: 1, hours: '05 to 11', name: 'Normal' }, { tod: 2, hours: '11 to 17', name: 'Normal' },
    { tod: 3, hours: '17 to 23', name: 'Peak' }, { tod: 4, hours: '23 to 05', name: 'Off-peak' }];
  const row = (time_period: string, a: number, b: number) => ({ time_period, inter_state_schedule_mwh: a, intra_state_share_mwh: b, total_share_mwh: a + b });
  const rows = [row('5 hrs to 11 hrs', 10, 10), row('11 hrs to 17 hrs', 40, 20), row('17 hrs to 23 hrs', 5, 0), row('23 hrs to 5 hrs', 2, 0)];
  const demandByBlock = flat(1000);                       // 24,000 kWh in each window
  const tariff = Array.from({ length: 96 }, (_, i) => ({ block: i + 1, tod: i >= 20 && i < 68 ? 'NORMAL' : i >= 68 && i < 92 ? 'PEAK' : 'OFF_PEAK_1', baseRate: 7 }));
  const base = todSettlement({ rows, demandByBlock, tariff });
  const s = windowSettlement(base, { windows, demandByBlock });
  const { buckets, total } = oaBuckets({ windows, rows, demandByBlock });
  assert.deepEqual(s.slots.map((x) => x.slot), buckets.map((b) => b.label));
  assert.deepEqual(s.slots.map((x) => x.name), ['Normal', 'Normal', 'Peak', 'Off-peak']);
  s.slots.forEach((x, i) => { close(x.excessIexKwh, buckets[i]!.iexLeftKwh); close(x.excessSolarKwh, buckets[i]!.solarLeftKwh); close(x.gridKwh, buckets[i]!.gridKwh); });
  close(s.total.excessIexKwh, total.iexLeftKwh); close(s.total.gridKwh, total.gridKwh); close(s.total.demandKwh, total.demandKwh);
  // by tariff slot the two Normal windows net together and hide the midday excess
  assert.ok(s.total.excessIexKwh > base.total.excessIexKwh);
  assert.equal(s.periods[1]!.slot, '11:00–17:00'); assert.equal(s.periods[1]!.mixed, false);
  assert.equal(windowSettlement(base, { windows: [], demandByBlock }), base);

  // and the daily table's days add up to it
  const { settleDays } = await import('../lib/settled-days.ts');
  const meter = new Map(Array.from({ length: 30 }, (_, d) => [`2026-11-${String(d + 1).padStart(2, '0')}`, new Array<number>(96).fill(1000 / 30)]));
  const days = settleDays({ month: '2026-11', meter, periods: s.periods, throughDay: '2026-11-30', windows: s.slots });
  const sum = (k: 'gridKwh' | 'excessIexKwh' | 'excessSolarKwh') => days.reduce((a, d) => a + (d[k] ?? 0), 0);
  close(sum('gridKwh'), s.total.gridKwh, 1e-3); close(sum('excessIexKwh'), s.total.excessIexKwh, 1e-3); close(sum('excessSolarKwh'), s.total.excessSolarKwh, 1e-3);
});
