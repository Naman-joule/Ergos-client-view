import { test } from 'node:test';
import assert from 'node:assert/strict';
import { billCharges, billSavings, slotBlocks, slotForPeriod, type BillHeaderIn, type BillTodIn, type UpsldcRowIn } from '../lib/bill-savings.ts';
import { CSS_RATE } from '../lib/settled.ts';

const close = (a: number, b: number, eps = 0.01) => assert.ok(Math.abs(a - b) <= eps, `${a} vs ${b}`);

// A65, bill no. 112630000926 for August 2026 consumption (OA purchase month July 2026), and UPSLDC's July 2026 account.
const header: BillHeaderIn = {
  line_loss_pct: 3, power_factor: 0.998, fppa_pct: -7.93, ed_pct: 7.5, rebate_pct: 1,
  energy_rs: 5191236.35, fixed_rs: 1087500, minimum_rs: 0, excess_demand_rs: 0, low_pf_rs: 0, ed_rs: 433562.44,
  fppa_rs: -497903.79, rebate_rs: 57808.33, lpsc_rs: 0, arrear_rs: 0, net_payable_rs: 6214394.99,
};
const row = (tod: number, hours: string, consumption: number, periphery: number, available: number, billable: number, slab: number, rate: number, amount: number): BillTodIn =>
  ({ tod, hours, consumption_kvah: consumption, oa_periphery_kwh: periphery, available_kvah: available, extra_prev_kvah: 0,
    adjusted_kvah: available, billable_kvah: billable, slab_pct: slab, rate, amount_rs: amount });
const tod: BillTodIn[] = [
  row(1, '05 to 11', 228100, 127591.125, 124011.414, 104088.586, -15, 5.78, 601632.03),
  row(2, '11 to 17', 635400, 446314.136, 433792.297, 201607.703, 0, 6.80, 1370932.38),
  row(3, '17 to 23', 288300, 69812.197, 67853.538, 220446.462, 15, 7.82, 1723891.33),
  row(4, '23 to 05', 255900, 37120.788, 36079.323, 219820.677, 0, 6.80, 1494780.60),
];
const upsldc: UpsldcRowIn[] = [
  { time_period: '03 hrs to 5 hrs', inter_state_schedule_mwh: 38.34, intra_state_share_mwh: 0, total_share_mwh: 38.34, total_share_after_losses_mwh: 37.120788 },
  { time_period: '5 hrs to 10 hrs', inter_state_schedule_mwh: 60.85, intra_state_share_mwh: 70.931786, total_share_mwh: 131.781786, total_share_after_losses_mwh: 127.591125 },
  { time_period: '10 hrs to 19 hrs', inter_state_schedule_mwh: 235.1825, intra_state_share_mwh: 225.79058, total_share_mwh: 460.97308, total_share_after_losses_mwh: 446.314136 },
  { time_period: '19 hrs to 03 hrs', inter_state_schedule_mwh: 72.105, intra_state_share_mwh: 0.00014, total_share_mwh: 72.10514, total_share_after_losses_mwh: 69.812197 },
];

test('bill slot hours → blocks, and UPSLDC periods → the slot they overlap most', () => {
  assert.deepEqual(slotBlocks('05 to 11').slice(0, 2), [21, 22]);
  assert.equal(slotBlocks('23 to 05').length, 24);
  assert.equal(slotBlocks(null).length, 0);
  const slots = tod.map((t) => ({ tod: t.tod, hours: t.hours }));
  assert.equal(slotForPeriod('03 hrs to 5 hrs', slots), 4);
  assert.equal(slotForPeriod('5 hrs to 10 hrs', slots), 1);
  assert.equal(slotForPeriod('10 hrs to 19 hrs', slots), 2);   // 6 h in 11–17, 1 h in 05–11, 2 h in 17–23
  assert.equal(slotForPeriod('19 hrs to 03 hrs', slots), 3);   // 4 h each in 17–23 and 23–05: the slot it starts in
  assert.equal(slotForPeriod('nonsense', slots), null);
});

test('bill charges follow the bill: FPPA on energy + fixed, ED and rebate on that + FPPA', () => {
  const c = billCharges(5191236.35, header);
  close(c.fppaRs, -497903.79);
  close(c.edRs, 433562.44);
  close(c.rebateRs, 57808.33);
  close(c.totalRs, 6214394.99);   // net payable (no arrears)
});

test('A65 August 2026: UPSLDC matches the bill, settlement matches the bill, savings', () => {
  const s = billSavings({ header, tod, upsldc, blocks: [], days: [], iexCostRs: 2_000_000 });
  assert.equal(s.checks.upsldcToBill, true);
  assert.equal(s.checks.gridToBill, true);
  for (const x of s.slots) {
    close(x.upsldcPeripheryKwh, x.billPeripheryKwh, 0.001);
    close(x.gridKvah, x.billGridKvah, 0.01);
    close(x.iexKvah + x.solarKvah, tod.find((t) => t.tod === x.tod)!.available_kvah!, 0.01);
    assert.equal(x.excessIexKvah + x.excessSolarKvah, 0);
  }
  assert.deepEqual(s.slots.map((x) => x.periods.length), [1, 1, 1, 1]);
  close(s.actual.totalRs, 6214394.99, 0.02);

  // all-grid: every slot's whole consumption at its rate
  const energyAll = 228100 * 5.78 + 635400 * 6.80 + 288300 * 7.82 + 255900 * 6.80;
  close(s.allGrid.energyRs, energyAll);
  const iexKwh = 406.4775 * 1000 * 0.9682 * 0.97, solarKwh = 296.722506 * 1000 * 0.9682 * 0.97;
  close(s.iex.settledKwh, iexKwh, 0.01);
  close(s.iex.totalRs, 2_000_000 + iexKwh * CSS_RATE, 0.01);
  // solar: generation (B) × ₹3.39 + STU ₹0.3075 × 50% on B + wheeling ₹0.9318 × 50% on B × (1 − 3.18% STU loss)
  const gen = solarKwh / ((1 - 0.0318) * (1 - 0.03));
  close(s.solar.generationKwh, gen, 0.01);
  close(s.solar.stuRs, gen * 0.3075 * 0.5, 0.01);
  close(s.solar.wheelingRs, gen * (1 - 0.0318) * 0.9318 * 0.5, 0.01);
  close(s.solar.costRs, gen * 3.39 + gen * 0.3075 * 0.5 + gen * (1 - 0.0318) * 0.9318 * 0.5, 0.01);
  close(s.savingsRs, s.allGrid.totalRs - (6214394.99 + s.iex.totalRs + s.solar.costRs), 0.05);
  // the bill difference is the avoided energy × (1 + FPPA) × (1 + ED), so slot savings add up to the total
  close(s.slots.reduce((a, x) => a + x.savingsRs, 0), s.savingsRs, 1);   // the bill prints FPPA and ED rounded
  assert.ok(s.savingsRs > 0);
  close(s.savingsAfterRebateRs, s.savingsRs - (s.allGrid.rebateRs - s.actual.rebateRs), 0.05);
});

test('trades after CTU loss against UPSLDC A, per period, and days against the obligation reports', () => {
  // all of a period's purchase in its first block: 03–05 → block 13
  const blocks = [
    { block: 13, kwh: 39800, afterCtuKwh: 38317 },           // vs A 38,340: −0.06%
    { block: 21, kwh: 63185, afterCtuKwh: 60839 },           // vs 60,850
    { block: 41, kwh: 244350, afterCtuKwh: 235170 },         // vs 235,182.5
    { block: 77, kwh: 73820, afterCtuKwh: 71073 },           // vs 72,105: −1.4%
  ];
  const days = [{ date: '2026-07-01', tradeKwh: 14000, reportKwh: 14000 }, { date: '2026-07-02', tradeKwh: 15000, reportKwh: null },
    { date: '2026-07-03', tradeKwh: 15000, reportKwh: 13500 }];
  const s = billSavings({ header, tod, upsldc, blocks, days, iexCostRs: 0 });
  assert.deepEqual(s.periods.map((p) => p.ok), [true, true, true, false]);
  assert.equal(s.checks.tradesToUpsldc, false);
  close(s.periods[3]!.diffKwh, 71073 - 72105);
  assert.deepEqual(s.dayMismatches.map((d) => d.date), ['2026-07-02', '2026-07-03']);
});

test('extra purchased lapses (the cap); a slot with more OA than consumption credits its leftover to other slots, IEX first', () => {
  const small = tod.map((t) => t.tod === 1 ? { ...t, consumption_kvah: 100000, extra_prev_kvah: 5000, billable_kvah: 0 } : t);
  const s = billSavings({ header, tod: small, upsldc, blocks: [], days: [], iexCostRs: 0 });
  const x = s.slots[0]!;
  assert.equal(x.carriedUsedKvah, 0);
  close(x.overCapKvah, 5000, 0.001);
  assert.equal(x.gridKvah, 0);
  // IEX (≈ 57,260 kVAh) fits in the 100,000 consumed, so what's left is all solar: credited to other slots, or excess
  assert.equal(x.excessIexKvah, 0);
  close(x.excessSolarKvah + x.movedOutKvah, x.iexKvah + x.solarKvah - 5000 - 100000, 0.001);
  close(s.slots.reduce((a, z) => a + z.movedInKvah, 0) > 0 ? 1 : 0, x.movedOutKvah > 0 ? 1 : 0);
});

test('billCharges leaves excess demand out of the FPPA, ED and rebate base, and adds no ED when the bill charges none', async () => {
  const { billCharges } = await import('../lib/bill-savings.ts');
  // Haldiram B1, Sep 2026 consumption, as printed: FPPA −2,00,959.54, ED 2,72,560.96, rebate 36,341.46
  const h = { fixed_rs: 580420.50, minimum_rs: 0, excess_demand_rs: 116841, low_pf_rs: 0, fppa_pct: -5.24, ed_pct: 7.5, rebate_pct: 1, ed_rs: 272560.96 } as never;
  const c = billCharges(3254685.19, h);
  assert.ok(Math.abs(c.fppaRs - -200959.54) < 0.01, String(c.fppaRs));
  assert.ok(Math.abs(c.edRs - 272560.96) < 0.01, String(c.edRs));
  assert.ok(Math.abs(c.rebateRs - 36341.46) < 0.01, String(c.rebateRs));
  const exempt = billCharges(3254685.19, { ...(h as object), ed_rs: 0 } as never);
  assert.equal(exempt.edRs, 0);
});
