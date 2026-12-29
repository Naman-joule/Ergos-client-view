import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BANKING_LOSS, billBuckets, oaBuckets, settle3 } from '../lib/oa-buckets.ts';
import { bankChain, bankInFor, bankingOf, chainBuckets, type BankState, type ChainMonthIn } from '../lib/oa-banking.ts';
import { oaSeriesStep, type OaSeries, type OaSeriesMonth } from '../lib/oa-series.ts';
import { sumBuckets } from '../lib/group-overview.ts';
import { settleAgainst, STU_LOSS, WHEELING_LOSS } from '../lib/settled.ts';

const near = (a: number, b: number, msg?: string) => assert.ok(Math.abs(a - b) < 1e-6, `${msg ?? ''} ${a} ≠ ${b}`);
const K = (1 - STU_LOSS) * (1 - WHEELING_LOSS) * 1000;           // MWh of UPSLDC's B → kWh delivered
const WINTER = [{ tod: 1, hours: '05 to 11' }, { tod: 2, hours: '11 to 17' }, { tod: 3, hours: '17 to 23' }, { tod: 4, hours: '23 to 05' }];
const SUMMER = [{ tod: 1, hours: '05 to 10' }, { tod: 2, hours: '10 to 19' }, { tod: 3, hours: '19 to 03' }, { tod: 4, hours: '03 to 05' }];
const perBlock = (blocks: [number, number], kwh: number) => {
  const r = new Array<number>(96).fill(0);
  for (let b = blocks[0]; b <= blocks[1]; b++) r[b - 1] = kwh;
  return r;
};
// 05–11 is blocks 21–44 (24 blocks); 11–17 is 45–68
const MORNING: [number, number] = [21, 44];

test('100 units of solar, 80 used: 20 surplus banks 18.4 into next month', () => {
  const s = settle3(0, 0, 100, 80);
  near(s.solarUsedKwh, 80); near(s.solarLeftKwh, 20); near(s.gridKwh, 0);
  // a whole bucket: the same through oaBuckets (solar given so that it delivers exactly 100 kWh)
  const { buckets } = oaBuckets({
    windows: WINTER, rows: [{ time_period: '5 hrs to 11 hrs', inter_state_schedule_mwh: 0, intra_state_share_mwh: 100 / K }],
    demandByBlock: perBlock(MORNING, 80 / 24),
  });
  near(buckets[0]!.solarLeftKwh, 20); near(buckets[0]!.bankOutKwh, 18.4);
  assert.equal(BANKING_LOSS, 0.08);
});

test('order: IEX, then banked solar, then this month’s solar; banked left over lapses', () => {
  const a = settle3(50, 30, 40, 100);
  near(a.iexUsedKwh, 50); near(a.bankUsedKwh, 30); near(a.solarUsedKwh, 20); near(a.solarLeftKwh, 20); near(a.gridKwh, 0);
  const b = settle3(50, 30, 40, 60);
  near(b.iexUsedKwh, 50); near(b.bankUsedKwh, 10); near(b.solarUsedKwh, 0); near(b.bankLeftKwh, 20); near(b.solarLeftKwh, 40);
  const c = settle3(10, 5, 5, 40);
  near(c.gridKwh, 20);
});

test('with nothing banked, the netting is settleAgainst’s (IEX first, then solar)', () => {
  for (const [iex, solar, demand] of [[10, 20, 25], [30, 5, 20], [0, 50, 10], [5, 5, 100], [0, 0, 3]] as const) {
    const s = settle3(iex, 0, solar, demand), t = settleAgainst(iex, solar, demand);
    near(s.iexUsedKwh, t.iexUsedKwh); near(s.solarUsedKwh, t.solarUsedKwh); near(s.gridKwh, t.gridKwh);
    near(s.iexLeftKwh, t.excessIexKwh); near(s.solarLeftKwh, t.excessSolarKwh);
  }
  const { total } = oaBuckets({ windows: WINTER, rows: [{ time_period: '5 hrs to 11 hrs', inter_state_schedule_mwh: 1, intra_state_share_mwh: 2 }],
    demandByBlock: perBlock(MORNING, 100) });
  near(total.bankKwh, 0); near(total.bankUsedKwh, 0); near(total.usedKwh, total.iexUsedKwh + total.solarUsedKwh);
});

const month = (m: string, solarMwh: number, demandKwhPerBlock: number, extra: Partial<ChainMonthIn> = {}): ChainMonthIn => ({
  month: m, windows: WINTER, complete: true,
  rows: [{ time_period: '5 hrs to 11 hrs', inter_state_schedule_mwh: 0, intra_state_share_mwh: solarMwh }],
  demandByBlock: perBlock(MORNING, demandKwhPerBlock), ...extra,
});

test('the chain banks each month’s surplus into the same window next month; banked solar is never banked again', () => {
  // November: 10 MWh of solar against 24 × 200 = 4.8 MWh → surplus. December: 2 MWh of solar against 7.2 MWh.
  const nov = month('2026-11', 10, 200), dec = month('2026-12', 2, 300);
  const chain = bankChain([dec, nov]);   // order given doesn't matter
  const intoDec = chain.get('2026-12')!;
  assert.equal(intoDec.known, true); assert.equal(intoDec.fromMonth, '2026-11');
  const novSurplus = 10 * K - 4800;
  near(intoDec.parcels.reduce((a, p) => a + p.kwh, 0), novSurplus * 0.92);
  const decB = chainBuckets(dec, intoDec);
  near(decB.buckets[0]!.bankKwh, novSurplus * 0.92, 'all of it in 05–11');
  for (const b of decB.buckets.slice(1)) near(b.bankKwh, 0, 'none in the other windows');
  // December: IEX 0, banked used first, then its own solar; its own solar left (only) banks into January
  const decDemand = 7200;
  near(decB.buckets[0]!.bankUsedKwh, Math.min(novSurplus * 0.92, decDemand));
  const intoJan = chain.get('2027-01')!;
  near(intoJan.parcels.reduce((a, p) => a + p.kwh, 0), decB.total.solarLeftKwh * 0.92);
});

test('banked solar used first frees this month’s own solar to bank', () => {
  // December's own 6 MWh would all be used without banking; with November's banked used first, some of it is left
  const nov = month('2026-11', 10, 200), dec = month('2026-12', 6, 300);
  const chain = bankChain([nov, dec]);
  const without = chainBuckets(dec, null).total, withBank = chainBuckets(dec, chain.get('2026-12')).total;
  assert.ok(withBank.solarLeftKwh > without.solarLeftKwh);
  near(withBank.bankUsedKwh + withBank.solarUsedKwh, Math.min(withBank.bankKwh + 6 * K, 7200));
});

test('a month whose meter is short banks nothing, and says so', () => {
  const chain = bankChain([month('2026-11', 10, 200, { complete: false }), month('2026-12', 2, 300)]);
  const s = chain.get('2026-12')!;
  assert.equal(s.known, false); assert.equal(s.reason, 'meter-short'); assert.deepEqual(s.parcels, []);
  near(chainBuckets(month('2026-12', 2, 300), s).total.bankKwh, 0);
  assert.equal(bankingOf(s, chainBuckets(month('2026-12', 2, 300), s).total).known, false);
});

test('winter → summer: a window’s surplus is shared by block overlap, the total kept', () => {
  // winter 05–11 (blocks 21–44) into summer 05–10 (21–40) and 10–19 (41–76): 20 and 4 of its 24 blocks
  const parcels = [{ blocks: Array.from({ length: 24 }, (_, i) => 21 + i), kwh: 240 }];
  assert.equal(bankInFor(parcels, [{ tod: 3, blocks: [70, 71] }]).size, 0, 'a window with none of its blocks gets nothing');
  const wins = [{ tod: 1, blocks: Array.from({ length: 20 }, (_, i) => 21 + i) }, { tod: 2, blocks: Array.from({ length: 36 }, (_, i) => 41 + i) }];
  const m = bankInFor(parcels, wins);
  near(m.get(1)!, 200); near(m.get(2)!, 40); near([...m.values()].reduce((a, v) => a + v, 0), 240);
  // through the chain, February (winter) into March (summer windows)
  const chain = bankChain([month('2026-02', 10, 200), { ...month('2026-03', 0, 0), windows: SUMMER }]);
  const b = chainBuckets({ ...month('2026-03', 0, 0), windows: SUMMER }, chain.get('2026-03')).total;
  near(b.bankKwh, (10 * K - 4800) * 0.92);
});

test('a read bill: banked kWh go in as kVAh (÷ PF); the bill’s "extra purchased" lapses, never carried in', () => {
  const tod = [
    { tod: 1, hours: '05 to 11', consumption_kvah: 1000, oa_periphery_kwh: null, available_kvah: null, extra_prev_kvah: 300, adjusted_kvah: null, billable_kvah: null, slab_pct: 0, rate: null, amount_rs: null },
    { tod: 2, hours: '11 to 17', consumption_kvah: 1000, oa_periphery_kwh: null, available_kvah: null, extra_prev_kvah: 0, adjusted_kvah: null, billable_kvah: null, slab_pct: 0, rate: null, amount_rs: null },
  ];
  const without = billBuckets({ tod, rows: [], lineLossPct: 0, pf: 0.9 });
  near(without.buckets[0]!.carriedKwh, 0); near(without.buckets[0]!.gridKwh, 1000);
  const bank: BankState = { month: '2026-12', fromMonth: '2026-11', known: true, reason: null, provisional: false,
    parcels: [{ blocks: Array.from({ length: 24 }, (_, i) => 21 + i), kwh: 90 }] };
  const b = chainBuckets({ month: '2026-12', windows: WINTER, rows: [], demandByBlock: [], complete: true, bill: { tod, lineLossPct: 0, pf: 0.9 } }, bank);
  near(b.buckets[0]!.carriedKwh, 0); near(b.buckets[0]!.bankKwh, 100); near(b.buckets[0]!.demandKwh, 1000); near(b.buckets[0]!.gridKwh, 900);
});

// a month-long series: 30 days of the same demand, November ended
const days = Array.from({ length: 30 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`);
const sMonth = (cm: string, solarMwh: number, bank: BankState | null = null): OaSeriesMonth => ({
  consumptionMonth: cm, oaMonth: '2026-10', windowsFrom: 'season', source: 'meter', windows: WINTER,
  rows: [{ time_period: '5 hrs to 11 hrs', inter_state_schedule_mwh: 0, intra_state_share_mwh: solarMwh }], names: Array(96).fill('Normal'), bank,
});

test('the slider’s steps settle with what was banked in, as the chain does', () => {
  const intoNov: BankState = { month: '2026-11', fromMonth: '2026-10', known: true, reason: null, provisional: false,
    parcels: [{ blocks: Array.from({ length: 24 }, (_, i) => 21 + i), kwh: 1000 }] };
  const daily = perBlock(MORNING, 10);
  const s: OaSeries = { today: '2026-11-30', todayIdx: 29, partial: false, meterDates: days, meterDaily: days.map(() => daily),
    thisMonth: sMonth('2026-11', 10, intoNov), nextMonth: null, nextDays: 0 };
  const step = oaSeriesStep(s, 'day=2026-11-30')!;
  const chain = chainBuckets({ month: '2026-11', windows: WINTER, rows: s.thisMonth.rows, demandByBlock: perBlock(MORNING, 300), complete: true }, intoNov);
  near(step.total.bankKwh, 1000); near(step.total.bankUsedKwh, chain.total.bankUsedKwh); near(step.total.solarLeftKwh, chain.total.solarLeftKwh);
  assert.equal(step.banking?.fromMonth, '2026-10'); near(step.banking!.outKwh, step.total.solarLeftKwh * 0.92);
});

test('next month’s step gets this month’s projected surplus, banked', () => {
  // the current month: 10 days metered of 30; the series projects the rest at the daily average
  const today = '2026-11-10';
  const metered = days.slice(0, 10);
  const daily = perBlock(MORNING, 10);
  const s: OaSeries = { today, todayIdx: 9, partial: true, meterDates: metered, meterDaily: metered.map(() => daily),
    thisMonth: sMonth('2026-11', 10), nextMonth: { ...sMonth('2026-12', 1), oaMonth: '2026-11' }, nextDays: 31 };
  const end = oaSeriesStep(s, 'day=2026-11-30')!;
  const next = oaSeriesStep(s, 'month=2026-12')!;
  near(next.total.bankKwh, end.total.solarLeftKwh * 0.92);
  assert.equal(next.banking?.fromMonth, '2026-11'); assert.equal(next.banking?.inProvisional, true);
});

test('the group adds the plants’ banked figures up', () => {
  const intoNov: BankState = { month: '2026-11', fromMonth: '2026-10', known: true, reason: null, provisional: false,
    parcels: [{ blocks: Array.from({ length: 24 }, (_, i) => 21 + i), kwh: 1000 }] };
  const daily = perBlock(MORNING, 10);
  const mk = (m: OaSeriesMonth): OaSeries => ({ today: '2026-11-30', todayIdx: 29, partial: false, meterDates: days, meterDaily: days.map(() => daily),
    thisMonth: m, nextMonth: null, nextDays: 0 });
  const a = oaSeriesStep(mk(sMonth('2026-11', 10, intoNov)), 'day=2026-11-30')!;
  const b = oaSeriesStep(mk(sMonth('2026-11', 2, intoNov)), 'day=2026-11-30')!;
  const g = sumBuckets([a, b])!;
  for (const k of ['bankKwh', 'bankUsedKwh', 'bankLeftKwh', 'bankOutKwh'] as const) near(g.total[k], a.total[k] + b.total[k], k);
  near(g.banking!.inKwh, a.banking!.inKwh + b.banking!.inKwh);
  near(g.total.usedKwh, g.total.iexUsedKwh + g.total.bankUsedKwh + g.total.solarUsedKwh);
});
