import { test } from 'node:test';
import assert from 'node:assert/strict';
import { consolidate, type PlantMonth, type SavingsOf } from '../lib/consolidated-billing.ts';
import type { RealisedSavings } from '../lib/settled.ts';
import type { EnergyAccountRow } from '../lib/queries/upsldc.ts';
import type { RealisedInputs } from '../lib/queries/realised.ts';
import type { DiscomBill } from '../lib/queries/bill-reading.ts';

const acct = [{ time_period: '00:00-06:00' } as EnergyAccountRow];
const inputs = {} as RealisedInputs;

/** a savings result with only the fields the totals read */
const sv = (p: Partial<RealisedSavings>): RealisedSavings => ({
  periods: [], settled: 0, baseKwh: 0, gridCostRs: null, edCostRs: null, fppaCostRs: null, finalGridCostRs: null,
  intra: 0, solarKwh: 0, solarCostRs: 0, iexCostRs: 0, inter: 0, iexSettledKwh: 0, cssRs: 0, iexTotalRs: 0, savingsRs: null, setOffGridRs: null, notSetOffRs: null, ...p,
} as RealisedSavings);

/** a DISCOM bill reading with the net payable and ToD rows the consolidation reads */
const bill = (net: number | null, tod: { tod: number; hours: string | null; consumption_kvah: number; billable_kvah: number; amount_rs: number }[]) =>
  ({ reading: { net_payable_rs: net }, tod } as unknown as DiscomBill);

const plant = (id: number, over: Partial<PlantMonth> = {}): PlantMonth =>
  ({ plantId: id, plantName: `Plant ${id}`, account: acct, inputs, discom: null, ...over });

/** a fake savings function: looks the plant up by its account marker */
const fakeSavings = (byName: Record<string, RealisedSavings>): SavingsOf => (account, input) => {
  const name = (account[0] as unknown as { name: string }).name;
  void input;
  return byName[name]!;
};

test('savings add up across plants and name the plants left out', () => {
  const plants = [
    plant(1, { account: [{ name: 'a' } as unknown as EnergyAccountRow] }),
    plant(2, { account: [{ name: 'b' } as unknown as EnergyAccountRow] }),
    plant(3, { account: [] }), // no UPSLDC account for the month
  ];
  const savingsOf = fakeSavings({
    a: sv({ savingsRs: 100, finalGridCostRs: 1000, solarCostRs: 200, iexTotalRs: 300, solarKwh: 10, iexSettledKwh: 20 }),
    b: sv({ savingsRs: 50, finalGridCostRs: 500, solarCostRs: 100, iexTotalRs: 150, solarKwh: 5, iexSettledKwh: 7 }),
  });
  const c = consolidate(plants, savingsOf);
  assert.deepEqual(c.savings.included, ['Plant 1', 'Plant 2']);
  assert.deepEqual(c.savings.missing, ['Plant 3']);
  assert.equal(c.savings.savingsRs, 150);
  assert.equal(c.savings.finalGridCostRs, 1500);
  assert.equal(c.savings.solarCostRs, 300);
  assert.equal(c.savings.iexTotalRs, 450);
  assert.equal(c.savings.solarKwh, 15);
  assert.equal(c.savings.iexSettledKwh, 27);
});

test('a plant whose savings cannot be priced is left out, not counted as zero', () => {
  const plants = [plant(1, { account: [{ name: 'a' } as unknown as EnergyAccountRow] }), plant(2, { account: [{ name: 'b' } as unknown as EnergyAccountRow] })];
  const c = consolidate(plants, fakeSavings({
    a: sv({ savingsRs: 100, finalGridCostRs: 1000 }),
    b: sv({ savingsRs: null }), // no tariff for the month
  }));
  assert.equal(c.savings.savingsRs, 100);
  assert.deepEqual(c.savings.missing, ['Plant 2']);
});

test('no plant with savings gives no savings total at all', () => {
  const c = consolidate([plant(1, { account: [] })], fakeSavings({}));
  assert.equal(c.savings.savingsRs, null);
  assert.equal(c.savings.finalGridCostRs, null);
  assert.deepEqual(c.savings.included, []);
});

test('the bill: net payable summed over the plants with a bill, the rest named', () => {
  const plants = [
    plant(1, { discom: bill(1000, []) }),
    plant(2, { discom: bill(2500, []) }),
    plant(3, { discom: bill(null, []) }),
    plant(4, { discom: null }),
  ];
  const c = consolidate(plants, fakeSavings({}));
  assert.equal(c.bill.netPayableRs, 3500);
  assert.deepEqual(c.bill.included, ['Plant 1', 'Plant 2']);
  assert.deepEqual(c.bill.missing, ['Plant 3', 'Plant 4']);
});

test('ToD rows are matched by their hours, not by slot number', () => {
  // plant 2 prints the same two windows as slots 5 and 6: they are still the same slots
  const plants = [
    plant(1, { discom: bill(1, [
      { tod: 1, hours: '05 to 11', consumption_kvah: 100, billable_kvah: 60, amount_rs: 500 },
      { tod: 2, hours: '11 to 17', consumption_kvah: 200, billable_kvah: 90, amount_rs: 900 },
    ]) }),
    plant(2, { discom: bill(1, [
      { tod: 5, hours: '05 to 11', consumption_kvah: 300, billable_kvah: 40, amount_rs: 100 },
      { tod: 6, hours: '11 to 17', consumption_kvah: 50, billable_kvah: 10, amount_rs: 20 },
    ]) }),
  ];
  const c = consolidate(plants, fakeSavings({}));
  assert.equal(c.tod.length, 2);
  assert.deepEqual(c.tod[0], { tod: 1, hours: '05 to 11', consumptionKvah: 400, billableKvah: 100, amountRs: 600, plants: 2 });
  assert.deepEqual(c.tod[1], { tod: 2, hours: '11 to 17', consumptionKvah: 250, billableKvah: 100, amountRs: 920, plants: 2 });
  assert.equal(c.hoursDiffer, false);
});

test('slots with different hours stay apart and are not added together', () => {
  const plants = [
    plant(1, { discom: bill(1, [
      { tod: 1, hours: '05 to 11', consumption_kvah: 100, billable_kvah: 60, amount_rs: 500 },
      { tod: 2, hours: '11 to 17', consumption_kvah: 200, billable_kvah: 90, amount_rs: 900 },
    ]) }),
    plant(2, { discom: bill(1, [
      { tod: 2, hours: '12 to 17', consumption_kvah: 50, billable_kvah: 10, amount_rs: 20 },
    ]) }),
  ];
  const c = consolidate(plants, fakeSavings({}));
  assert.deepEqual(c.tod.map((t) => [t.hours, t.consumptionKvah, t.plants]), [['05 to 11', 100, 1], ['11 to 17', 200, 1], ['12 to 17', 50, 1]]);
});

test('a plant with two rows for the same hours keeps them apart', () => {
  const plants = [
    plant(1, { discom: bill(1, [
      { tod: 1, hours: '05 to 11', consumption_kvah: 100, billable_kvah: 60, amount_rs: 500 },
      { tod: 2, hours: '05 to 11', consumption_kvah: 30, billable_kvah: 20, amount_rs: 50 },
    ]) }),
    plant(2, { discom: bill(1, [
      { tod: 1, hours: '5 hrs to 11 hrs', consumption_kvah: 10, billable_kvah: 5, amount_rs: 9 },
    ]) }),
  ];
  const c = consolidate(plants, fakeSavings({}));
  assert.deepEqual(c.tod.map((t) => [t.consumptionKvah, t.plants]), [[110, 2], [30, 1]]);
});

test('a slot only some plants have is added up from those plants', () => {
  const plants = [
    plant(1, { discom: bill(1, [{ tod: 1, hours: null, consumption_kvah: 10, billable_kvah: 5, amount_rs: 50 }]) }),
    plant(2, { discom: bill(1, [{ tod: 2, hours: null, consumption_kvah: 20, billable_kvah: 8, amount_rs: 80 }]) }),
  ];
  const c = consolidate(plants, fakeSavings({}));
  assert.deepEqual(c.tod.map((t) => [t.tod, t.plants]), [[1, 1], [2, 1]]);
  assert.equal(c.hoursDiffer, false);
});

test('each plant keeps its own figures, most savings first, plants without savings last', () => {
  const tod = (c: number, b: number) => [{ tod: 1, hours: '05 to 10', consumption_kvah: c, billable_kvah: b, amount_rs: 1 }];
  const plants = [
    plant(1, { account: [], discom: bill(900, tod(40, 30)) }), // no UPSLDC account: savings null, bill kept
    plant(2, { account: [{ name: 'b' } as unknown as EnergyAccountRow], discom: bill(500, tod(20, 15)) }),
    plant(3, { account: [{ name: 'c' } as unknown as EnergyAccountRow] }), // no bill
  ];
  const c = consolidate(plants, fakeSavings({
    b: sv({ savingsRs: 50, finalGridCostRs: 500, solarCostRs: 100, iexTotalRs: 150 }),
    c: sv({ savingsRs: 80, finalGridCostRs: 800, solarCostRs: 300, iexTotalRs: 0 }),
  }));
  assert.deepEqual(c.plants.map((p) => p.plantId), [3, 2, 1]);
  assert.deepEqual(c.plants[1], {
    plantId: 2, plantName: 'Plant 2', savingsRs: 50, finalGridCostRs: 500, solarCostRs: 100, iexTotalRs: 150,
    consumptionKvah: 20, billableKvah: 15, netPayableRs: 500,
  });
  assert.equal(c.plants[0]!.netPayableRs, null);
  assert.equal(c.plants[0]!.consumptionKvah, null);
  assert.equal(c.plants[2]!.savingsRs, null);
  assert.equal(c.plants[2]!.consumptionKvah, 40);
});
