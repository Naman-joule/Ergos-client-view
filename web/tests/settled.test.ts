import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STU_LOSS, WHEELING_LOSS, fppaOverride, gridCharges, isWinterMonth, keepFactor, landedRate, pctLabel, periodBlocks, periodLabel, powerFactor, realisedSavings, settle, settledByBlock, slotOf, toWinterSlots, periodSlot, todSettlement, iexSettledRate, settleAgainst, CSS_RATE, netMeteredSlot } from '../lib/settled.ts';

const close = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

test('rates are 3.18% STU and 3% wheeling', () => {
  assert.equal(pctLabel(STU_LOSS), '3.18%');
  assert.equal(pctLabel(WHEELING_LOSS), '3%');
  assert.equal(keepFactor(STU_LOSS), '0.9682');
  assert.equal(keepFactor(WHEELING_LOSS), '0.9700');
});

test('the STU step reproduces UPSLDC’s own "after losses" column (Haldiram A65, Nov 2026)', () => {
  const s = settle(622.055659);
  close(s.afterStu, 602.274289);
  close(s.settled, 602.274289 * 0.97);
});

test('settled = x × (1 − STU) × (1 − wheeling), and the losses add back up to x', () => {
  const s = settle(191.528356);
  close(s.settled, 191.528356 * 0.9682 * 0.97);
  close(s.stuLoss + s.wheelingLoss + s.settled, s.total);
  close(s.wheelingLoss, s.afterStu * 0.03);
});

test('zero in, zero out', () => {
  assert.deepEqual(settle(0), { total: 0, stuLoss: 0, afterStu: 0, wheelingLoss: 0, settled: 0 });
});

test('UPSLDC time periods read as clock ranges', () => {
  assert.equal(periodLabel('5 hrs to 11 hrs'), '05:00 – 11:00');
  assert.equal(periodLabel('23 hrs to 5 hrs'), '23:00 – 05:00');
  assert.equal(periodLabel('19 hrs to 03 hrs'), '19:00 – 03:00');
  assert.equal(periodLabel('Peak'), 'Peak');
});

test('UPSLDC time periods map to their 15-minute blocks, wrapping past midnight', () => {
  const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
  assert.deepEqual(periodBlocks('5 hrs to 11 hrs'), range(21, 44));
  assert.deepEqual(periodBlocks('17 hrs to 23 hrs'), range(69, 92));
  assert.deepEqual(periodBlocks('23 hrs to 5 hrs'), [...range(93, 96), ...range(1, 20)]);
  assert.deepEqual(periodBlocks('03 hrs to 5 hrs'), range(13, 20));
  assert.deepEqual(periodBlocks('10 hrs to 19 hrs'), range(41, 76));
  assert.deepEqual(periodBlocks('19 hrs to 03 hrs'), [...range(77, 96), ...range(1, 12)]);
  assert.deepEqual(periodBlocks('Peak'), []);
});

test('final grid rate = ToD rate × (1 + FPPA) × (1 + ED): ED is charged on grid + FPPA', () => {
  close(landedRate(6.8, 0), 7.31);
  close(landedRate(7.82, 0), 8.4065);
  close(landedRate(6.8, -1.52), 6.8 * (1 - 0.0152) * 1.075);
  close(landedRate(6.8, -5.24), 6.8 * 0.9476 * 1.075);
});

test('FPPA cost is a share of the grid cost; ED cost is 7.5% of grid + FPPA', () => {
  const g = gridCharges(1_000_000, -5.24);
  close(g.fppaCostRs, -52_400);
  close(g.edCostRs, 71_070);
  close(g.finalGridCostRs, 1_018_670);
});

// Haldiram A65, November 2026 (the December 2026 bill), PVVNL 33 kV ToD rates, FPPA 0%
const nov = [
  { label: '5 hrs to 11 hrs', total: 191.528356, todRate: 6.8, fppaPct: 0 },
  { label: '11 hrs to 17 hrs', total: 305.962, todRate: 6.8, fppaPct: 0 },
  { label: '17 hrs to 23 hrs', total: 82.485, todRate: 7.82, fppaPct: 0 },
  { label: '23 hrs to 5 hrs', total: 42.080, todRate: 5.78, fppaPct: 0 },
];

test('realised savings: grid cost per period, solar on B, minus IEX', () => {
  const r = realisedSavings({ periods: nov, intra: 275.171, iexCostRs: 2_000_000 });
  const p0 = r.periods[0]!;
  close(p0.settled, 191.528356 * 0.9682 * 0.97);
  close(p0.baseKwh, (p0.settled * 1000) / 0.998);
  close(p0.gridCostRs!, p0.baseKwh * 6.8, 1e-6);
  close(p0.edCostRs!, p0.gridCostRs! * 0.075, 1e-6);
  assert.equal(p0.fppaCostRs, 0);
  close(p0.finalGridCostRs!, p0.baseKwh * 7.31, 1e-6);
  const grid = r.periods.reduce((a, p) => a + p.baseKwh * p.todRate!, 0);
  close(r.gridCostRs!, grid, 1e-6);
  close(r.edCostRs!, grid * 0.075, 1e-6);
  close(r.finalGridCostRs!, grid * 1.075, 1e-6);
  close(r.solarKwh, 275.171 * 0.9682 * 0.97 * 1000, 1e-6);
  close(r.solarCostRs, r.solarKwh * 4.2536, 1e-6);
  assert.equal(Math.round(r.solarCostRs), 1_099_249);
  close(r.savingsRs!, r.finalGridCostRs! - r.solarCostRs - 2_000_000, 1e-6);
});

test('a period with no ToD rate leaves savings unknown', () => {
  const r = realisedSavings({ periods: [{ ...nov[0]!, todRate: null }, nov[1]!], intra: 100, iexCostRs: 0 });
  assert.equal(r.gridCostRs, null);
  assert.equal(r.finalGridCostRs, null);
  assert.equal(r.savingsRs, null);
  assert.equal(r.periods[0]!.landedRate, null);
  assert.ok(r.periods[1]!.gridCostRs! > 0);
});

test('winter ToD slots from September to March', () => {
  assert.equal(isWinterMonth('2026-09'), true);
  assert.equal(isWinterMonth('2026-12'), true);
  assert.equal(isWinterMonth('2027-03'), true);
  assert.equal(isWinterMonth('2026-04'), false);
  assert.equal(isWinterMonth('2026-08'), false);
  assert.equal(slotOf('off_peak_1'), 'off-peak');
  assert.equal(slotOf('OFFPEAK'), 'off-peak');
  assert.equal(slotOf('normal_2'), 'normal');
  assert.equal(slotOf('PEAK'), 'peak');
});

test('a summer-laid tariff is re-laid on the winter slots with its own slot rates', () => {
  // PVVNL September 2026 as stored: peak 19–03, normal 03–05 and 10–19, off-peak 05–10
  const summer = Array.from({ length: 96 }, (_, i) => {
    const block = i + 1;
    const tod = block >= 77 || block <= 12 ? 'PEAK' : block >= 21 && block <= 40 ? 'OFFPEAK' : 'NORMAL';
    const baseRate = tod === 'PEAK' ? 7.82 : tod === 'OFFPEAK' ? 5.78 : 6.8;
    return { block, tod, baseRate, fppcaPct: 0 };
  });
  const w = toWinterSlots(summer);
  assert.equal(w[0]!.tod, 'off-peak'); close(w[0]!.baseRate!, 5.78);     // 00:00, was peak
  assert.equal(w[20]!.tod, 'normal'); close(w[20]!.baseRate!, 6.8);      // 05:00, was off-peak
  assert.equal(w[68]!.tod, 'peak'); close(w[68]!.baseRate!, 7.82);       // 17:00, was normal
  assert.equal(w[92]!.tod, 'off-peak'); close(w[92]!.baseRate!, 5.78);   // 23:00, was peak
});

test('FPPA overrides apply to every plant in their state, for that month only', () => {
  assert.equal(fppaOverride('Uttar Pradesh', '2026-09'), -5.24);
  assert.equal(fppaOverride('uttar pradesh ', '2026-09'), -5.24);
  assert.equal(fppaOverride('Uttar Pradesh', '2026-10'), -9.17);
  assert.equal(fppaOverride('Uttar Pradesh', '2026-08'), -7.93);
  assert.equal(fppaOverride('Uttar Pradesh', '2026-05'), 10);
  assert.equal(fppaOverride('Uttar Pradesh', '2026-02'), -2.42);
  assert.equal(fppaOverride('Uttar Pradesh', '2026-11'), -3.32);
  assert.equal(fppaOverride('Uttar Pradesh', '2026-12'), null);
  assert.equal(fppaOverride('Assam', '2026-09'), null);
  assert.equal(fppaOverride(null, '2026-09'), null);
});

test('CSS is ₹0.49 per kWh on the IEX units settled: UPSLDC inter-state (A) after STU and wheeling', () => {
  // Haldiram A65, July 2026: A = 406.4775 MWh → 3,81,744.97 kWh settled
  const r = realisedSavings({ periods: nov, intra: 0, inter: 406.4775, iexCostRs: 1_000_000 });
  close(r.iexSettledKwh, 381744.97, 0.01);
  close(r.cssRs, 381744.97 * 0.49, 0.01);
  close(r.iexTotalRs, 1_000_000 + r.cssRs);
  close(r.savingsRs!, r.finalGridCostRs! - r.solarCostRs - r.iexTotalRs);
});

test('base grid ToD consumption uses the state’s power factor for the month, else 0.998', () => {
  assert.equal(powerFactor('Uttar Pradesh', '2026-08'), 0.997);
  assert.equal(powerFactor('uttar pradesh', '2026-09'), 0.997);
  assert.equal(powerFactor('Uttar Pradesh', '2026-03'), 0.997);
  assert.equal(powerFactor('Uttar Pradesh', '2026-07'), 0.998);
  assert.equal(powerFactor('Uttar Pradesh', '2026-10'), 0.998);
  assert.equal(powerFactor('Assam', '2026-08'), 0.998);
  assert.equal(powerFactor(null, '2026-08'), 0.998);
  const at = (pf: number) => realisedSavings({ periods: nov, intra: 0, iexCostRs: 0, pf });
  close(at(0.997).baseKwh, at(0.998).baseKwh * 0.998 / 0.997, 1e-6);
  close(at(0.998).baseKwh, at(0.998).settled * 1000 / 0.998, 1e-6);
});

// winter layout (bill issued in October): off-peak 23–05, normal 05–17, peak 17–23
const winterTariff = Array.from({ length: 96 }, (_, i) => {
  const block = i + 1;
  const tod = block >= 21 && block <= 68 ? 'NORMAL' : block >= 69 && block <= 92 ? 'PEAK' : 'OFF_PEAK_1';
  return { block, tod, baseRate: tod === 'PEAK' ? 7.82 : tod === 'NORMAL' ? 6.8 : 5.78 };
});

test('a UPSLDC period sits in the ToD slot it starts in; one that runs into another slot is mixed', () => {
  assert.deepEqual(periodSlot('5 hrs to 10 hrs', winterTariff), { slot: 'normal', tod: 'normal', mixed: false });
  assert.deepEqual(periodSlot('10 hrs to 19 hrs', winterTariff), { slot: 'normal', tod: 'normal', mixed: true });
  assert.deepEqual(periodSlot('19 hrs to 3 hrs', winterTariff), { slot: 'peak', tod: 'peak', mixed: true });
  assert.deepEqual(periodSlot('nonsense', winterTariff), { slot: null, tod: '', mixed: false });
});

test('ToD settlement: A and B after losses against the period’s metered demand', () => {
  const k = (1 - STU_LOSS) * (1 - WHEELING_LOSS);
  const demandByBlock = new Array(96).fill(1000);           // 1,000 kWh in every block over the month
  const rows = [
    { time_period: '5 hrs to 10 hrs', inter_state_schedule_mwh: 10, intra_state_share_mwh: 2, total_share_mwh: 12 },   // 20 blocks → 20,000 kWh
    { time_period: '17 hrs to 23 hrs', inter_state_schedule_mwh: 30, intra_state_share_mwh: 0, total_share_mwh: 30 },  // 24 blocks → 24,000 kWh
    { time_period: '23 hrs to 5 hrs', inter_state_schedule_mwh: 1, intra_state_share_mwh: 0, total_share_mwh: 1 },     // 24 blocks
  ];
  const s = todSettlement({ rows, demandByBlock, tariff: winterTariff, pf: 0.997 });
  const [day, peak, night] = s.periods;
  close(day!.iexKwh, 10_000 * k); close(day!.solarKwh, 2_000 * k);
  close(day!.settledKwh, 12_000 * k); close(day!.lossKwh, 12_000 - 12_000 * k);
  close(day!.stuLossKwh + day!.wheelingLossKwh, day!.lossKwh);
  close(day!.baseKvah, (12_000 * k) / 0.997);
  close(day!.demandKwh, 20_000); close(day!.gridKwh, 20_000 - 12_000 * k); close(day!.excessKwh, 0);
  // more settled than demand: no grid, the rest is excess
  close(peak!.demandKwh, 24_000); close(peak!.gridKwh, 0); close(peak!.excessKwh, 30_000 * k - 24_000);
  assert.equal(night!.slot, 'off-peak'); assert.equal(night!.hours, 6);
  // slots come in off-peak, normal, peak order, and add up to the total
  assert.deepEqual(s.slots.map((x) => x.slot), ['off-peak', 'normal', 'peak']);
  for (const key of ['settledKwh', 'demandKwh', 'gridKwh', 'excessKwh', 'iexKwh'] as const) {
    close(s.slots.reduce((a, x) => a + x[key], 0), s.total[key]);
  }
  // excess in one slot doesn't cancel another slot's grid
  close(s.total.gridKwh, day!.gridKwh + night!.gridKwh);
  close(s.total.excessKwh, peak!.excessKwh);
});

test('settled units spread evenly over their period’s blocks', () => {
  const s = todSettlement({ rows: [{ time_period: '23 hrs to 1 hrs', inter_state_schedule_mwh: 8, intra_state_share_mwh: 4, total_share_mwh: 12 }],
    demandByBlock: new Array(96).fill(0), tariff: winterTariff });
  const { iex, solar } = settledByBlock(s.periods);
  close(iex[92]!, s.periods[0]!.iexKwh / 8); close(iex[0]!, s.periods[0]!.iexKwh / 8); close(iex[50]!, 0);
  close(solar.reduce((a, b) => a + b, 0), s.periods[0]!.solarKwh);
});

test('periods in one ToD slot net against each other before grid and excess; slots never do', () => {
  const k = (1 - STU_LOSS) * (1 - WHEELING_LOSS);
  const demandByBlock = new Array(96).fill(1000);
  // 05–10 and 10–17 both start in normal (winter): 20 and 28 blocks → 20,000 and 28,000 kWh of demand
  const rows = [
    { time_period: '5 hrs to 10 hrs', inter_state_schedule_mwh: 40, intra_state_share_mwh: 0, total_share_mwh: 40 },   // well over its demand
    { time_period: '10 hrs to 17 hrs', inter_state_schedule_mwh: 0, intra_state_share_mwh: 0, total_share_mwh: 0 },    // all grid
  ];
  const s = todSettlement({ rows, demandByBlock, tariff: winterTariff });
  const normal = s.slots.find((x) => x.slot === 'normal')!;
  close(normal.demandKwh, 48_000); close(normal.settledKwh, 40_000 * k);
  close(normal.gridKwh, 48_000 - 40_000 * k); close(normal.excessKwh, 0);       // netted: no excess
  close(s.periods[0]!.excessKwh, 40_000 * k - 20_000);                           // a period on its own would show excess
  close(s.total.gridKwh, normal.gridKwh); close(s.total.excessKwh, 0);
});

test('excess is split IEX first: IEX meets demand before solar', () => {
  // IEX below demand: all the excess is solar
  const a = settleAgainst(300, 500, 600);
  assert.deepEqual([a.excessKwh, a.excessIexKwh, a.excessSolarKwh, a.iexUsedKwh, a.solarUsedKwh, a.gridKwh], [200, 0, 200, 300, 300, 0]);
  // IEX alone above demand: IEX beyond demand is excess IEX, all solar is excess too
  const b = settleAgainst(700, 100, 600);
  assert.deepEqual([b.excessKwh, b.excessIexKwh, b.excessSolarKwh, b.iexUsedKwh, b.solarUsedKwh], [200, 100, 100, 600, 0]);
  // short: grid, no excess
  const c = settleAgainst(100, 100, 600);
  assert.deepEqual([c.gridKwh, c.excessKwh, c.netKwh], [400, 0, -400]);
});

test('excess IEX is priced at the IEX cost per settled kWh plus CSS', () => {
  close(iexSettledRate(1_000_000, 200_000)!, 5 + CSS_RATE);
  assert.equal(iexSettledRate(1000, 0), null);
});

test('netMeteredSlot: midday surplus solar covers the same slot\'s evening grid over the month', () => {
  // September A65, Normal 05–19 as the meter shows it block by block: grid 472.5 MWh and 40.7 MWh surplus solar
  const n = netMeteredSlot({ demandKwh: 921_000, iexKwh: 300_000, solarKwh: 189_200, bankKwh: 0, blockGridKwh: 472_500 });
  close(n.gridKwh, 921_000 - 300_000 - 189_200);
  close(n.excessSolarKwh, 0);
  close(n.solarUsedKwh, 189_200);
  close(n.offsetKwh, 472_500 - n.gridKwh);
});

test('netMeteredSlot: solar beyond the whole slot\'s consumption stays excess, IEX first', () => {
  const n = netMeteredSlot({ demandKwh: 100, iexKwh: 70, solarKwh: 50, bankKwh: 0, blockGridKwh: 10 });
  close(n.gridKwh, 0);
  close(n.iexUsedKwh, 70);
  close(n.solarUsedKwh, 30);
  close(n.excessSolarKwh, 20);
  close(n.excessIexKwh, 0);
  close(n.offsetKwh, 10);
  const m = netMeteredSlot({ demandKwh: 100, iexKwh: 120, solarKwh: 10, bankKwh: 0, blockGridKwh: 5 });
  close(m.excessIexKwh, 20);
  close(m.excessSolarKwh, 10);
});

test('netMeteredSlot: banking stays as drawn; the rest nets against what is left', () => {
  const n = netMeteredSlot({ demandKwh: 100, iexKwh: 40, solarKwh: 30, bankKwh: 20, blockGridKwh: 15 });
  close(n.gridKwh, 10);
  close(n.offsetKwh, 5);
});

test('realised savings price only what the DISCOM set off: FPPA and ED on the set-off', () => {
  const periods = [{ label: '05 hrs to 11 hrs', total: 1, todRate: 10, fppaPct: -3.32 }];
  const all = realisedSavings({ periods, intra: 0, iexCostRs: 0, pf: 1 });
  const s = realisedSavings({ periods, intra: 0, iexCostRs: 0, pf: 1, setOffGridRs: 6000 });
  const settledRs = all.gridCostRs!;
  assert.equal(s.gridCostRs, settledRs);
  assert.ok(Math.abs(s.notSetOffRs! - (settledRs - 6000)) < 1e-6);
  assert.ok(Math.abs(s.fppaCostRs! - 6000 * -0.0332) < 1e-6);
  assert.ok(Math.abs(s.finalGridCostRs! - 6000 * (1 - 0.0332) * 1.075) < 1e-6);
  assert.equal(all.setOffGridRs, null);
});
