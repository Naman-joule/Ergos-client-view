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
/** consumption in the given blocks only (the other windows draw nothing, so no surplus moves to them) */
const only = (from: number, to: number, kwhPerBlock: number) => Array.from({ length: 96 }, (_, i) => {
  const b = i + 1; return (from <= to ? b >= from && b <= to : b >= from || b <= to) ? kwhPerBlock : 0;
});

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
  const { buckets } = oaBuckets({ windows: upWindowsFor('2026-10'), rows: summer, demandByBlock: only(21, 44, 30000 / 24) });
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
  const { buckets } = oaBuckets({ windows: upWindowsFor('2026-10'), rows: summer.slice(0, 1), demandByBlock: only(93, 20, 50000 / 24) });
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
  // the settlement page keeps each window's surplus; the buckets credit it to the other windows (moveSurplus)
  s.slots.forEach((x, i) => {
    const b = buckets[i]!;
    close(x.excessIexKwh + x.excessSolarKwh, b.leftKwh + b.movedOutKwh); close(x.gridKwh, b.gridKwh + b.movedInKwh);
  });
  close(s.total.gridKwh, total.gridKwh + total.movedInKwh); close(s.total.demandKwh, total.demandKwh);
  assert.ok(total.movedOutKwh > 0);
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

test('A65’s November 2026 bill: the cap, the solar the bill printed as credited to 11–17, and nothing left to bank', async () => {
  const { billBuckets } = await import('../lib/oa-buckets.ts');
  const t = (tod: number, hours: string, prev: number, consumption: number, slab: number, adjusted: number | null) => ({ tod, hours, prev_kvah: prev,
    consumption_kvah: consumption, oa_periphery_kwh: null, available_kvah: null, extra_prev_kvah: null, adjusted_kvah: adjusted, billable_kvah: null,
    slab_pct: slab, rate: null, amount_rs: null });
  // the bill's adjusted units: 11–17 took 43,400 kVAh more than its own OA (05–11's solar left)
  const tod = [t(1, '05 to 11', 230800, 187400, 0, 187400), t(2, '11 to 17', 664800, 543900, 0, 389197.794),
    t(3, '17 to 23', 302600, 237600, 15, 64666.77), t(4, '23 to 05', 241300, 182600, -15, 30621.413)];
  // the bill's available kVAh per window, as A and B with no losses and PF 1 (MWh × 1000 = kVAh)
  const rows = [
    { time_period: '5 hrs to 11 hrs', inter_state_schedule_mwh: 100, intra_state_share_mwh: 151.711277 },
    { time_period: '11 hrs to 17 hrs', inter_state_schedule_mwh: 200, intra_state_share_mwh: 145.797794 },
    { time_period: '17 hrs to 23 hrs', inter_state_schedule_mwh: 64.66677, intra_state_share_mwh: 0 },
    { time_period: '23 hrs to 5 hrs', inter_state_schedule_mwh: 30.621413, intra_state_share_mwh: 0 },
  ];
  const { buckets, total } = billBuckets({ tod, rows, lineLossPct: 0, pf: 1, stu: 0 });
  close(buckets[0]!.overCapKwh, 20911.277, 0.01);                       // the bill's "extra purchased" (20,911)
  close(buckets[0]!.movedOutKwh, 43400, 0.01); close(buckets[1]!.movedInKwh, 43400, 0.01);
  [187400, 389197.794, 64666.77, 30621.413].forEach((v, i) => close(buckets[i]!.usedKwh, v, 0.01));   // adjusted
  [0, 154702.206, 172933.23, 151978.587].forEach((v, i) => close(buckets[i]!.gridKwh, v, 0.01));     // billable
  close(total.usedKwh, 671885.977, 0.01);
  close(total.leftKwh, 0); close(total.bankOutKwh, 0);
  // without the printed adjusted units solar stays in its window: 05–11's 43,400 is banked, 11–17 draws it from the grid
  const own = billBuckets({ tod: tod.map((x) => ({ ...x, adjusted_kvah: null })), rows, lineLossPct: 0, pf: 1, stu: 0 });
  close(own.buckets[0]!.movedOutKwh, 0); close(own.buckets[0]!.solarLeftKwh, 43400, 0.01);
  close(own.buckets[1]!.gridKwh, 154702.206 + 43400, 0.01);
});

test('solar stays in its window: none of it goes to peak or off-peak, what’s left is banked', async () => {
  const { oaBuckets } = await import('../lib/oa-buckets.ts');
  const windows = [{ tod: 1, hours: '05 to 11', name: 'Normal' }, { tod: 2, hours: '11 to 17', name: 'Normal' },
    { tod: 3, hours: '17 to 23', name: 'Peak' }, { tod: 4, hours: '23 to 05', name: 'Off-peak' }];
  const { buckets, total } = oaBuckets({ windows, rows: [{ time_period: '11 hrs to 17 hrs', inter_state_schedule_mwh: 0, intra_state_share_mwh: 100 }],
    demandByBlock: flat(1000), stu: 0, wheeling: 0 });
  buckets.forEach((b) => { close(b.movedInKwh, 0); close(b.movedOutKwh, 0); });
  close(buckets[1]!.solarUsedKwh, 24000); close(buckets[1]!.solarLeftKwh, 76000);
  [0, 2, 3].forEach((i) => close(buckets[i]!.gridKwh, 24000));
  close(total.bankOutKwh, 76000 * 0.92);
});

test('IEX left moves value for value: ÷ 0.85 into off-peak, ÷ 1.15 into peak, same-rate windows first', async () => {
  const { oaBuckets } = await import('../lib/oa-buckets.ts');
  const windows = [{ tod: 1, hours: '05 to 11', name: 'Normal' }, { tod: 2, hours: '11 to 17', name: 'Normal' },
    { tod: 3, hours: '17 to 23', name: 'Peak' }, { tod: 4, hours: '23 to 05', name: 'Off-peak' }];
  const row = (p: string, iex: number) => ({ time_period: p, inter_state_schedule_mwh: iex, intra_state_share_mwh: 0 });
  // 11–17 holds 100 MWh of IEX (no losses, so kWh = MWh × 1000) and uses none: only off-peak draws
  const off = oaBuckets({ windows, rows: [row('11 hrs to 17 hrs', 100)], demandByBlock: only(93, 20, 1_000_000 / 32), stu: 0, wheeling: 0 });
  close(off.buckets[1]!.movedOutKwh, 100000); close(off.buckets[3]!.movedInKwh, 100000 / 0.85);
  // only peak draws, and less than it would take: the rest lapses (IEX is never banked)
  const peak = oaBuckets({ windows, rows: [row('11 hrs to 17 hrs', 100)], demandByBlock: only(69, 92, 46000 / 24), stu: 0, wheeling: 0 });
  close(peak.buckets[2]!.movedInKwh, 46000); close(peak.buckets[2]!.gridKwh, 0);
  close(peak.buckets[1]!.movedOutKwh, 46000 * 1.15); close(peak.buckets[1]!.iexLeftKwh, 100000 - 46000 * 1.15);
  close(peak.total.bankOutKwh, 0);
  // a Normal window with room takes before peak and off-peak
  const all = oaBuckets({ windows, rows: [row('11 hrs to 17 hrs', 100)], demandByBlock: flat(1000), stu: 0, wheeling: 0 });
  close(all.buckets[0]!.movedInKwh, 24000); close(all.buckets[3]!.movedInKwh, 24000); close(all.buckets[2]!.movedInKwh, 24000);
  close(all.buckets[1]!.movedOutKwh, 24000 + 24000 * 0.85 + 24000 * 1.15);
  // 11–17 uses 24,000 itself first
  close(all.buckets[1]!.iexUsedKwh, 24000);
  close(all.buckets[1]!.iexLeftKwh, 100000 - 24000 - 24000 - 24000 * 0.85 - 24000 * 1.15);
});

test('the cap: OA over the window’s OA-month consumption lapses, IEX and solar in proportion', async () => {
  const { oaBuckets } = await import('../lib/oa-buckets.ts');
  const windows = [{ tod: 1, hours: '05 to 11', name: 'Normal' }];
  const rows = [{ time_period: '5 hrs to 11 hrs', inter_state_schedule_mwh: 30, intra_state_share_mwh: 70 }];
  const { buckets } = oaBuckets({ windows, rows, demandByBlock: flat(0), stu: 0, wheeling: 0, cap: new Map([[1, 80000]]) });
  close(buckets[0]!.overCapKwh, 20000); close(buckets[0]!.iexLeftKwh, 24000); close(buckets[0]!.solarLeftKwh, 56000);
  close(buckets[0]!.bankOutKwh, 56000 * 0.92);
  close(buckets[0]!.deliveredKwh, 100000);
});

test('a read bill’s printed credits decide which window takes the surplus (C1, October 2026: into off-peak)', async () => {
  const { billBuckets } = await import('../lib/oa-buckets.ts');
  const t = (tod: number, hours: string, prev: number, consumption: number, slab: number, adjusted: number) => ({ tod, hours, prev_kvah: prev,
    consumption_kvah: consumption, oa_periphery_kwh: null, available_kvah: null, extra_prev_kvah: null, adjusted_kvah: adjusted, billable_kvah: null,
    slab_pct: slab, rate: null, amount_rs: null });
  // available 72,421 / 366,006 / 37,545 / 12,287 kVAh; 11–17 capped at 337,110 (28,896 over), 313,620 left after its own 23,490
  const tod = [t(5, '05 to 11', 999999, 211050, 0, 72421), t(6, '11 to 17', 337110, 23490, 0, 23490),
    t(7, '17 to 23', 999999, 209970, 15, 37545), t(8, '23 to 05', 999999, 953790, -15, 381252)];
  const rows = [
    { time_period: '5 hrs to 11 hrs', inter_state_schedule_mwh: 72.421, intra_state_share_mwh: 0 },
    { time_period: '11 hrs to 17 hrs', inter_state_schedule_mwh: 366.006, intra_state_share_mwh: 0 },
    { time_period: '17 hrs to 23 hrs', inter_state_schedule_mwh: 37.545, intra_state_share_mwh: 0 },
    { time_period: '23 hrs to 5 hrs', inter_state_schedule_mwh: 12.287, intra_state_share_mwh: 0 },
  ];
  const { buckets } = billBuckets({ tod, rows, lineLossPct: 0, pf: 1, stu: 0 });
  close(buckets[1]!.overCapKwh, 28896); close(buckets[1]!.movedOutKwh, 313620);
  close(buckets[0]!.movedInKwh, 0); close(buckets[3]!.movedInKwh, 313620 / 0.85, 0.5);
  close(buckets[3]!.usedKwh, 381252, 0.5);
  close(buckets[0]!.gridKwh, 211050 - 72421);
});

test('the DISCOM’s set-off, A65 November 2026: Σ adjusted kVAh × ToD rate = the bill’s energy saved', async () => {
  const { billBuckets } = await import('../lib/oa-buckets.ts');
  const { discomSetOff } = await import('../lib/oa-buckets.ts');
  const t = (tod: number, hours: string, prev: number, consumption: number, slab: number, adjusted: number) => ({ tod, hours, prev_kvah: prev,
    consumption_kvah: consumption, oa_periphery_kwh: null, available_kvah: null, extra_prev_kvah: null, adjusted_kvah: adjusted, billable_kvah: null,
    slab_pct: slab, rate: null, amount_rs: null });
  const tod = [t(1, '05 to 11', 230800, 187400, 0, 187400), t(2, '11 to 17', 664800, 543900, 0, 389197.794),
    t(3, '17 to 23', 302600, 237600, 15, 64666.77), t(4, '23 to 05', 241300, 182600, -15, 30621.413)];
  const rows = [
    { time_period: '5 hrs to 11 hrs', inter_state_schedule_mwh: 112.249, intra_state_share_mwh: 139.462277 },
    { time_period: '11 hrs to 17 hrs', inter_state_schedule_mwh: 139.479, intra_state_share_mwh: 206.318794 },
    { time_period: '17 hrs to 23 hrs', inter_state_schedule_mwh: 63.683, intra_state_share_mwh: 0.98377 },
    { time_period: '23 hrs to 5 hrs', inter_state_schedule_mwh: 30.621413, intra_state_share_mwh: 0 },
  ];
  const { buckets } = billBuckets({ tod, rows, lineLossPct: 0, pf: 1, stu: 0 });
  const rateOf = (h: number) => (h >= 17 && h < 23 ? 7.82 : h >= 23 || h < 5 ? 5.78 : 6.8);
  const tariff = Array.from({ length: 96 }, (_, i) => ({ block: i + 1, tod: null, baseRate: rateOf(Math.floor(i / 4)), fppcaPct: -3.32 }));
  const so = discomSetOff(buckets, tariff, 'bill', '112630001226')!;
  close(so.units, 671885.977, 1);
  close(so.gridRs, 4603551, 10);
  close(so.overCap, 20911.277, 1);
  close(so.moved, 43400, 1);
});
