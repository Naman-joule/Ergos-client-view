import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STU_LOSS, WHEELING_LOSS, fppaOverride, gridCharges, isWinterMonth, keepFactor, landedRate, pctLabel, periodBlocks, periodLabel, powerFactor, realisedSavings, settle, slotOf, toWinterSlots } from '../lib/settled.ts';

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

test('FPPA overrides apply to their DISCOM and month only', () => {
  assert.equal(fppaOverride('PVVNL', '2026-09'), -5.24);
  assert.equal(fppaOverride('pvvnl ', '2026-09'), -5.24);
  assert.equal(fppaOverride('PVVNL', '2026-10'), -9.17);
  assert.equal(fppaOverride('PVVNL', '2026-08'), -7.93);
  assert.equal(fppaOverride('PVVNL', '2026-05'), 10);
  assert.equal(fppaOverride('PVVNL', '2026-11'), null);
  assert.equal(fppaOverride('MVVNL', '2026-09'), null);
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
