import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildEstimatedBillInputs, estimateAheadDays, estimateMeterRange } from '../lib/bill-estimate.ts';
import { billSavings, type BillHeaderIn, type BillTodIn, type UpsldcRowIn } from '../lib/bill-savings.ts';
import { upWindowsFor } from '../lib/oa-buckets.ts';

const close = (a: number, b: number, eps = 0.01) => assert.ok(Math.abs(a - b) <= eps, `${a} vs ${b}`);

const winterTariff = Array.from({ length: 96 }, (_, i) => {
  const b = i + 1;
  if (b >= 21 && b <= 68) return { block: b, tod: 'normal', baseRate: 6.8, fppcaPct: 0 };
  if (b >= 69 && b <= 92) return { block: b, tod: 'peak', baseRate: 7.82, fppcaPct: 0 };
  return { block: b, tod: 'off_peak', baseRate: 5.78, fppcaPct: 0 };
});

const priorHeader: BillHeaderIn = {
  line_loss_pct: 3, power_factor: 0.999, fppa_pct: -9.17, ed_pct: 7.5, rebate_pct: 1,
  energy_rs: 11035663.45, fixed_rs: 1239750, minimum_rs: 0, excess_demand_rs: 0, low_pf_rs: 0,
  ed_rs: 838000, fppa_rs: -1125000, rebate_rs: 111000, lpsc_rs: 0, arrear_rs: 0, net_payable_rs: 12000000,
};

const priorTod: BillTodIn[] = [
  { tod: 5, hours: '05 to 11', consumption_kvah: 410220, oa_periphery_kwh: 0, available_kvah: 0, extra_prev_kvah: 0, adjusted_kvah: 0, billable_kvah: 410220, slab_pct: 0, rate: 6.8, amount_rs: 2789496 },
  { tod: 6, hours: '11 to 17', consumption_kvah: 481140, oa_periphery_kwh: 0, available_kvah: 0, extra_prev_kvah: 0, adjusted_kvah: 0, billable_kvah: 481140, slab_pct: 0, rate: 6.8, amount_rs: 3271752 },
  { tod: 7, hours: '17 to 23', consumption_kvah: 428436, oa_periphery_kwh: 0, available_kvah: 0, extra_prev_kvah: 0, adjusted_kvah: 0, billable_kvah: 428436, slab_pct: 15, rate: 7.82, amount_rs: 3350449.52 },
  { tod: 8, hours: '23 to 05', consumption_kvah: 310608, oa_periphery_kwh: 0, available_kvah: 0, extra_prev_kvah: 0, adjusted_kvah: 0, billable_kvah: 310608, slab_pct: -15, rate: 5.78, amount_rs: 1795314.24 },
];

const upsldc: UpsldcRowIn[] = [
  { time_period: '5 hrs to 11 hrs', inter_state_schedule_mwh: 50, intra_state_share_mwh: 40, total_share_mwh: 90, total_share_after_losses_mwh: null },
  { time_period: '11 hrs to 17 hrs', inter_state_schedule_mwh: 80, intra_state_share_mwh: 90, total_share_mwh: 170, total_share_after_losses_mwh: null },
  { time_period: '17 hrs to 23 hrs', inter_state_schedule_mwh: 20, intra_state_share_mwh: 0, total_share_mwh: 20, total_share_after_losses_mwh: null },
  { time_period: '23 hrs to 5 hrs', inter_state_schedule_mwh: 0, intra_state_share_mwh: 0, total_share_mwh: 0, total_share_after_losses_mwh: null },
];

test('Nov 2026 estimate builds slot inputs and feeds billSavings cleanly', () => {
  const demandByBlock = new Array<number>(96).fill(15000); // 15 MWh per block across 96 blocks = 1,440 MWh
  const windows = upWindowsFor('2026-11');
  const { header, tod, assumptions } = buildEstimatedBillInputs({
    month: '2026-11',
    oaMonth: '2026-10',
    issueMonth: '2026-12',
    state: 'Uttar Pradesh',
    windows,
    demandByBlock,
    tariff: winterTariff,
    upsldc,
    priorHeader,
    priorTod,
  });

  // November 2026's FPPA is set in the app (lib/settled.ts), so it wins over the prior bill's −9.17
  assert.equal(assumptions.fppaSource, 'override');
  assert.equal(assumptions.fppaPct, -3.32);
  assert.equal(assumptions.fixedRs, 1239750);
  assert.equal(assumptions.tariffSource, 'tariff');
  assert.equal(tod.length, 4);
  assert.deepEqual(tod.map((t) => t.rate), [6.8, 6.8, 7.82, 5.78]);
  assert.deepEqual(tod.map((t) => t.slab_pct), [0, 0, 15, -15]);

  const s = billSavings({ header, tod, upsldc, blocks: [], days: [], iexCostRs: 750_000 });
  assert.equal(s.checks.upsldcToBill, true);
  assert.equal(s.checks.gridToBill, true);
  assert.ok(s.actual.totalRs > 0);
  close(s.actualTotalRs, s.actual.totalRs + s.iex.totalRs + s.solar.costRs);
  assert.ok(s.allGrid.totalRs > s.actual.totalRs);
  close(s.slots.reduce((a, x) => a + x.savingsRs, 0), s.savingsRs, 1);
});

test('handles plant with no prior read bills using regulatory defaults', () => {
  const demandByBlock = new Array<number>(96).fill(10000);
  const { header, tod, assumptions } = buildEstimatedBillInputs({
    month: '2026-12',
    oaMonth: '2026-11',
    issueMonth: '2027-01',
    state: 'Uttar Pradesh',
    windows: upWindowsFor('2026-12'),
    demandByBlock,
    tariff: winterTariff,
    upsldc,
    priorHeader: null,
    priorTod: [],
  });

  assert.equal(assumptions.pf, 0.998);
  assert.equal(assumptions.lineLossPct, 3);
  assert.equal(assumptions.edPct, 7.5);
  assert.equal(assumptions.fixedRs, 0);
  assert.equal(assumptions.fppaSource, 'default');
  assert.equal(assumptions.fppaPct, 0);
  assert.deepEqual(tod.map((t) => t.slab_pct), [0, 0, 15, -15]);

  const s = billSavings({ header, tod, upsldc, blocks: [], days: [], iexCostRs: 600_000 });
  assert.equal(s.checks.gridToBill, true);
  assert.ok(s.savingsRs > 0);
});

test('marks ED exempt when prior bill had ed_rs === 0 and falls back to prior rates if tariff is empty', () => {
  const demandByBlock = new Array<number>(96).fill(10000);
  const { header, tod, assumptions } = buildEstimatedBillInputs({
    month: '2026-11',
    oaMonth: '2026-10',
    issueMonth: '2026-12',
    state: 'Uttar Pradesh',
    windows: upWindowsFor('2026-11'),
    demandByBlock,
    tariff: [],
    upsldc,
    priorHeader: { ...priorHeader, ed_rs: 0 },
    priorTod,
  });

  assert.equal(assumptions.edPct, 0);
  assert.equal(assumptions.tariffSource, 'prior-bill');
  assert.deepEqual(tod.map((t) => t.rate), [6.8, 6.8, 7.82, 5.78]);
  assert.equal(header.ed_rs, 0);
});

test('estimateMeterRange excludes partial today and estimateAheadDays scales incomplete months', () => {
  assert.deepEqual(estimateMeterRange('2026-12', '2026-12-16'), {
    from: '2026-12-01',
    to: '2026-12-15',
    partial: true,
    daysInMonth: 31,
  });
  assert.deepEqual(estimateMeterRange('2026-12', '2026-12-01'), {
    from: '2026-12-01',
    to: '2026-12-01',
    partial: true,
    daysInMonth: 31,
  });
  assert.deepEqual(estimateMeterRange('2026-11', '2026-12-16'), {
    from: '2026-11-01',
    to: '2026-11-30',
    partial: false,
    daysInMonth: 30,
  });

  // Current month with 15 completed days -> projects 16 remaining days
  assert.equal(estimateAheadDays('2026-12', 15), 16);
  // Past month with only 2 metered days (e.g. Sandila Nov 2026) -> projects 28 missing days
  assert.equal(estimateAheadDays('2026-11', 2), 28);
  // Complete month or zero meter days -> 0 projected days
  assert.equal(estimateAheadDays('2026-11', 30), 0);
  assert.equal(estimateAheadDays('2026-11', 0), 0);
});

test('a month with no FPPA set in the app takes the prior read bill’s', () => {
  const { assumptions } = buildEstimatedBillInputs({
    month: '2026-12', oaMonth: '2026-11', issueMonth: '2027-01', state: 'Uttar Pradesh',
    windows: upWindowsFor('2026-12'), demandByBlock: new Array<number>(96).fill(10000),
    tariff: winterTariff, upsldc, priorHeader, priorTod,
  });
  assert.equal(assumptions.fppaSource, 'prior-bill');
  assert.equal(assumptions.fppaPct, -9.17);
});
