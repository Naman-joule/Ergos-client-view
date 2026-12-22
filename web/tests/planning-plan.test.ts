import { test } from 'node:test';
import assert from 'node:assert/strict';
import { strFromU8, unzipSync } from 'fflate';
import { dailyLoad, prevMonthLevel } from '../lib/planning/baseline.ts';
import { BID_CSV_HEAD, bidCsv, bidZip } from '../lib/planning/bid-csv.ts';
import { fitLanded } from '../lib/planning/landed.ts';
import { packPlan, unpackPlan } from '../lib/planning/pack.ts';
import { limitsFor, snapshot, todBlocks } from '../lib/planning/plan.ts';
import { heldBack, reviseInputs } from '../lib/planning/rules.ts';
import { leastSquares, median, nnls, quantile, roundEven, sum } from '../lib/planning/stats.ts';
import type { PlanResult, Revision } from '../lib/planning/types.ts';
import { forecast, inputs, LANDED, meterDays, MONTH, plan, plant, prices, WINDOWS } from './planning-fixture.ts';

const close = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} vs ${b}`);
const top = (r: PlanResult) => Math.max(...r.blocks.map((b) => b.mw));
const passed = (r: PlanResult) => assert.deepEqual(r.checks.filter((c) => !c.ok), []);

test('a month: bids are placed, inside every limit, and every check passes', () => {
  const r = plan();
  passed(r);
  assert.equal(r.days.length, 31);
  assert.ok(r.totals.bidMwh > 0 && r.totals.savingsP50 > 0);
  assert.equal(top(r), 2);
  for (const k of r.buckets) {
    assert.ok(k.plannedKwh <= 0.9 * Math.min(k.loadKwh, k.settleKwh) - k.solarKwh + 1e-6, k.bucket);
    close(k.capKwh - k.plannedKwh, k.headroomKwh);
  }
  // ₹7 a unit avoided, 10% margin: 0.9 × 7 × 0.9 loss factor − 2 = ₹3.67, in whole rupees per MWh
  assert.equal(r.blocks.find((b) => b.time.startsWith('12:00'))!.maxPrice, 3670);
  assert.ok(r.blocks.filter((b) => b.mw > 0).every((b) => b.p50! * 1000 <= b.maxPrice));
});

test('a bucket settles as a whole: a block may buy more than it uses, the bucket may not', () => {
  const small = plant({ normalKwh: plant().normalKwh / 4 }), r = plan({ plant: small });
  passed(r);
  assert.ok(r.blocks.some((b) => b.deliveredKwh > b.loadKwh), 'some block buys more than its own load');
  assert.ok(r.buckets.every((k) => k.plannedKwh + k.solarKwh <= Math.min(k.loadKwh, k.settleKwh) + 1e-6));
});

test('the cap follows the lower of the purchase month and the month whose bill settles it', () => {
  const full = plan(), load = full.settlement.load_kwh;
  const low = plan({ settlement: { ...full.settlement, load_kwh: Object.fromEntries(Object.entries(load).map(([k, v]) => [k, v / 5])) } });
  assert.ok(low.totals.bidMwh < full.totals.bidMwh);
  passed(low);
});

test('the lower of the NOC and contract demand is never passed', () => {
  assert.equal(top(plan({ limits: { noc_mw: 1.26, contract_kva: 5000 } })), 1.2);
  assert.equal(top(plan({ limits: { noc_mw: 3, contract_kva: 900 } })), 0.9);
  assert.equal(top(plan({ limits: { noc_mw: 0.05, contract_kva: 5000 } })), 0);
});

test('a NOC of zero buys nothing; it is not the same as no NOC', () => {
  const zero = plan({ limits: { noc_mw: 0, contract_kva: 5000 } });
  assert.equal(zero.totals.bidMwh, 0);
  assert.equal(zero.limits.block_cap_mw, 0);
  assert.ok(!zero.flags.some((f) => f.flag === 'NO_NOC'));
  const none = plan({ limits: undefined });
  assert.ok(none.flags.some((f) => f.flag === 'NO_NOC') && none.flags.some((f) => f.flag === 'CONTRACT_DEMAND_UNCONFIRMED'));
  assert.equal(heldBack(none, none.limits, 'T1'), 'Enter the NOC for T1 first.');
});

test('nothing is bid after the NOC ends', () => {
  const r = plan({ limits: { noc_mw: 2, contract_kva: 5000, noc_valid_to: '2030-01-10' } });
  assert.ok(r.days.every((d) => (d.date <= '2030-01-10') === d.bidMwh > 0));
  assert.ok(r.flags.some((f) => f.flag === 'NOC_ENDS'));
  passed(r);
});

test('days off: idle load, no bids; a whole month off is a plan with none', () => {
  const r = plan({ inputs: inputs({ off_days: ['2030-01-05'] }) });
  assert.equal(r.days[4]!.bidMwh, 0);
  assert.ok(r.days[4]!.loadMwh < r.days[3]!.loadMwh);
  const all = plan({ inputs: inputs({ off_days: r.days.map((d) => d.date) }) });
  assert.equal(all.totals.bidMwh, 0);
  assert.equal(all.totals.avgMaxPrice, 0);
  passed(all);
});

test('levels: season factors, a fixed MW, and a change on last month', () => {
  const load = (o: Parameters<typeof plan>[0]) => plan(o).totals.loadMwh, normal = load({});
  close(load({ seasonChoice: 'lean' }), normal * 0.95, 1e-3);
  close(load({ seasonChoice: 'high' }), normal * 1.1, 1e-3);
  const mw = plan({ inputs: inputs({ mw_segments: [{ mw: 1, from: '2030-01-10', to: '2030-01-12' }] }) });
  assert.deepEqual(mw.days.filter((d) => d.source === '1 MW').map((d) => d.date), ['2030-01-10', '2030-01-11', '2030-01-12']);
  close(mw.days[9]!.loadMwh, 24, 1e-6);
  // no December data: it says so and stays at the season's level
  assert.equal(prevMonthLevel(plant(), MONTH).kwhDay, null);
  close(load({ inputs: inputs({ mode: 'pct_prev', pct_prev: 50 }) }), normal);
});

test('no forecast, no bids, and it says why', () => {
  const r = plan({ prices: prices('2031-01') });
  assert.equal(r.totals.bidMwh, 0);
  assert.ok(r.flags.some((f) => f.flag === 'NO_PRICE_FORECAST'));
  const dear = plan({ prices: prices(MONTH, () => 9900) });
  assert.equal(dear.totals.bidMwh, 0);
});

test('a day that saves less than the minimum is not bid', () => {
  const all = plan(), day = all.days[0]!.savingsP50;
  const none = plan({ inputs: inputs({ settings: { min_day_savings: day * 50 } }) });
  assert.equal(none.totals.bidMwh, 0);
  assert.ok(none.days.some((d) => d.gated));
});

test('savings are lower when prices run high, higher when they run low', () => {
  const r = plan();
  assert.ok(r.totals.savingsP90 <= r.totals.savingsP50 && r.totals.savingsP50 <= r.totals.savingsP10);
});

const revise = (r: PlanResult, from: string): Revision => ({ no: 1, from, days: snapshot(r.blocks, from) }) as Revision;

test('a revision keeps the earlier days as they were bid and plans only the rest', () => {
  const first = plan(), rev = revise(first, '2030-01-16');
  const r = plan({ revision: rev, inputs: inputs({ off_days: ['2030-01-20'] }) });
  passed(r);
  for (const [i, b] of r.blocks.entries()) if (b.date < rev.from) { assert.equal(b.mw, first.blocks[i]!.mw); assert.equal(b.maxPrice, first.blocks[i]!.maxPrice); assert.ok(b.kept); }
  assert.equal(r.days[19]!.bidMwh, 0);
  assert.ok(r.buckets.every((k) => k.plannedKwh <= Math.max(k.capKwh, k.keptKwh) + 1e-6));
  assert.deepEqual(Object.keys(unzipSync(bidZip({ plant: r.plant, month: r.month, from: r.revision!.from, blocks: r.blocks })))[0], 'T1_2030-01_from_16/price-volume-graph-2030-01-16.csv');
});

test('a revision from the 1st is a new plan for the whole month', () => {
  const r = plan({ revision: revise(plan(), '2030-01-01') });
  assert.equal(r.revision, null);
  assert.ok(r.blocks.every((b) => !b.kept));
});

test('a revision that lost an earlier day is refused, not planned over', () => {
  const rev = revise(plan(), '2030-01-16');
  delete (rev.days as Record<string, unknown>)['2030-01-03'];
  assert.throws(() => plan({ revision: rev }), /every earlier day/);
});

test('earlier bids over a lower cap stay, and nothing is added to them', () => {
  const rev = revise(plan(), '2030-01-25'), r = plan({ revision: rev, plant: plant({ normalKwh: 100_000 }) });
  assert.ok(r.flags.some((f) => f.flag === 'EARLIER_BIDS_OVER_CAP'));
  passed(r);
});

test('revising: a later day of the month and a reason; SKU quantities shrink to the days left', () => {
  const c = { month: MONTH, inputs: inputs({ mode: 'production', qty: { AB100: 3100 } }), old: null, today: '2029-12-21', reason: 'New orders' };
  assert.equal(reviseInputs({ ...c, start: '2030-01-17' }).qty.AB100, 1500);
  assert.equal(reviseInputs({ ...c, start: '2030-01-01' }).qty.AB100, 3100);
  assert.throws(() => reviseInputs({ ...c, start: '2030-02-01' }), /January 2030/);
  assert.throws(() => reviseInputs({ ...c, start: '2030-01-05', today: '2030-01-05' }), /has closed/);
  assert.throws(() => reviseInputs({ ...c, start: '2030-01-05', reason: '' }), /why/);
});

test('a locked plan is held back when today\'s limits no longer allow it', () => {
  const r = plan(), now = (e: Parameters<typeof limitsFor>[0]) => heldBack(r, limitsFor(e, plant()), 'T1');
  assert.equal(now({ noc_mw: 2, contract_kva: 5000 }), null);
  assert.match(now({ noc_mw: 1, contract_kva: 5000 })!, /above today’s limit of 1 MW/);
  assert.match(now({ noc_mw: 0, contract_kva: 5000 })!, /above today’s limit of 0 MW/);
  assert.match(now({ noc_mw: 2, contract_kva: 5000, noc_valid_to: '2030-01-20' })!, /ends on 2030-01-20/);
  assert.match(heldBack({ ...r, checks: [{ check: 'x', ok: false, failures: 1, detail: '' }] }, r.limits, 'T1')!, /Checks failed: x/);
});

test('bid file: 96 blocks in the portal\'s layout, zero and zero where there is no bid', () => {
  const r = plan(), day = r.blocks.slice(0, 96), lines = bidCsv(day).split('\n');
  assert.equal(lines.length, 97);
  assert.equal(lines[0], BID_CSV_HEAD);
  assert.equal(lines[1], '1,00:00,00:00,0,B,0,0,N,0,0');
  const i = day.findIndex((b) => b.mw > 0), b = day[i]!, m = i * 15;
  assert.equal(lines[i + 1], `${i + 1},${[0, 1].map(() => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`).join()},${Math.floor(m / 60)},B,${b.maxPrice},${b.mw},N,0,0`);
  assert.throws(() => bidCsv(day.slice(1)), /blocks 1 to 96/);
  assert.throws(() => bidCsv(day.map((x) => ({ ...x, mw: 1, maxPrice: 0 }))), /needs a price/);
  assert.throws(() => bidCsv(day.map((x) => ({ ...x, mw: NaN }))), /needs a price/);
  const files = unzipSync(bidZip({ plant: 'T1', month: MONTH, from: null, blocks: r.blocks }));
  assert.equal(Object.keys(files).length, 31);
  const mwh = sum(Object.values(files).flatMap((f) => strFromU8(f).split('\n').slice(1).map((l) => Number(l.split(',')[6]) / 4)));
  close(mwh, r.totals.bidMwh, 1e-6);
});

test('a stored plan comes back with the same bids', () => {
  const r = plan({ inputs: inputs({ off_days: ['2030-01-05'] }) }), back = unpackPlan(JSON.parse(JSON.stringify(packPlan(r))));
  assert.equal(back.blocks.length, r.blocks.length);
  assert.deepEqual(back.blocks.map((b) => [b.date, b.block, b.bucket, b.kind, b.mw, b.maxPrice, b.mayNotClear]), r.blocks.map((b) => [b.date, b.block, b.bucket, b.kind, b.mw, b.maxPrice, b.mayNotClear]));
  close(sum(back.blocks.map((b) => b.savingsP50)), r.totals.savingsP50, 1);
});

test('ToD hours must cover the day once and have a rate', () => {
  assert.throws(() => todBlocks(plant(), WINDOWS.slice(1)), /do not cover the day once/);
  assert.throws(() => todBlocks(plant(), [...WINDOWS.slice(1), WINDOWS[1]!]), /do not cover the day once/);
  assert.throws(() => todBlocks(plant({ billTod: [] }), WINDOWS), /no grid rate/);
});

test('meter trust: gaps, spikes, zeros and a meter reading half are left out', () => {
  const days = meterDays();
  days[10]!.demand[5] = null; days[11]!.demand = days[11]!.demand.map(() => 5000); days[12]!.demand = days[12]!.demand.map(() => 0);
  const got = dailyLoad(days, []);
  assert.deepEqual([9, 10, 11, 12, 13].map((i) => got[i]!.usable), [true, false, false, false, true]);
  assert.ok(got[9]!.off && !got[13]!.off);
  const half = meterDays().map((d) => (d.date >= '2029-11-01' ? { ...d, demand: d.demand.map((x) => x! / 2) } : d));
  const month = (m: string) => ({ month: m, kwh: sum(meterDays().filter((d) => d.date.startsWith(m)).flatMap((d) => d.demand.map((x) => x!))) });
  assert.ok(dailyLoad(half, [month('2029-10')]).filter((d) => d.date >= '2029-11-05').every((d) => !d.usable), 'no bill yet, and well below the billed level');
  assert.ok(dailyLoad(half, [month('2029-10'), month('2029-11')]).filter((d) => d.month === '2029-11').every((d) => !d.usable), 'below its own bill');
});

test('landed cost: found again from statements; losses that are not believable are refused', () => {
  const st = Array.from({ length: 30 }, (_, i) => { const v = 20_000 + 500 * i; return { date: `2029-10-${String(i + 1).padStart(2, '0')}`, volumeKwh: v, adder: 1.6 + 1000 / v, cssRs: 0.4 * v }; });
  const lines = (f: number) => st.map((s) => ({ date: s.date, cleared: s.volumeKwh, kwh: s.volumeKwh * f })), l = fitLanded('T1', st, lines(0.9));
  close(l.perKwh, LANDED.perKwh, 1e-6); close(l.perDay, 1000, 1e-3); close(l.lossFactor, 0.9);
  assert.throws(() => fitLanded('T1', st, lines(0.5)), /not believable/);
  assert.throws(() => fitLanded('T1', st, []), /not believable/);
  assert.throws(() => fitLanded('T1', st.slice(0, 1), lines(0.9)), /too few/);
  assert.throws(() => fitLanded('T1', st.map((s) => ({ ...s, cssRs: null })), lines(0.9)), /no CSS/);
});

test('low and high prices come from how far the forecast has been out', () => {
  const p = prices().get('2030-01-01', 1)!;
  close(p.p50, 3.5); assert.ok(p.p10 > 0.8 * 3.5 && p.p10 < p.p50 && p.p90 > p.p50 && p.p90 < 1.2 * 3.5);
  assert.equal(prices().get('2030-02-01', 1), null);
  assert.equal(forecast().length, 31 * 96);
});

test('statistics match numpy and pandas', () => {
  assert.equal(quantile([1, 2, 3, 4], 0.1), 1.3);
  assert.equal(median([3, NaN, 1, 2]), 2);
  assert.deepEqual([0.5, 1.5, 2.5, -0.5].map(roundEven).map((x) => x + 0), [0, 2, 2, 0]);
  const [a, b] = leastSquares([[1, 1], [1, 2], [1, 3]], [3, 5, 7]) as [number, number]; close(a, 1); close(b, 2);
  assert.ok(nnls([[1, 1], [1, 2], [1, 3]], [3, 2, 1]).every((x) => x >= 0));
});
