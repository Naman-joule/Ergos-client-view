// "All plants" on the Savings and bill page: one client's plants added together for one bill month. Pure, so the
// node:test suite can load it. Each plant's figures come from the same functions its own page uses (billSavings for the
// realised savings, the DISCOM bill reading for the bill), then they are summed here. A plant with no UPSLDC account or
// no bill for the month is left out of the totals and named, so a partial total is never shown as the whole.

import type { EnergyAccountRow } from './queries/upsldc.ts';
import type { RealisedInputs } from './queries/realised.ts';
import type { DiscomBill } from './queries/bill-reading.ts';
import type { BillTodIn } from './bill-savings.ts';
import type { RealisedSavings } from './settled.ts';

/** One plant's inputs for the month. `account`: UPSLDC's energy account rows; `inputs`: the realised-savings inputs. */
export interface PlantMonth {
  plantId: number;
  plantName: string;
  account: EnergyAccountRow[];
  inputs: RealisedInputs | null;
  discom: DiscomBill | null;
}

export interface ConsolidatedSavings {
  /** plants whose realised savings are in the totals, and those left out (named) */
  included: string[];
  missing: string[];
  /** ₹: the grid cost the plants would have paid without open access, and what they paid for solar and IEX */
  finalGridCostRs: number | null;
  solarCostRs: number;
  iexTotalRs: number;
  /** ₹: the savings, the sum of each plant's own savings */
  savingsRs: number | null;
  /** kWh: solar and IEX units settled, summed */
  solarKwh: number;
  iexSettledKwh: number;
}

export interface ConsolidatedBill {
  included: string[];
  missing: string[];
  /** ₹: the bills' net payable, summed */
  netPayableRs: number | null;
}

export interface TodTotal {
  tod: number;
  /** the slot's hours, when every plant that has the slot reads them the same */
  hours: string | null;
  consumptionKvah: number;
  billableKvah: number;
  amountRs: number;
  /** how many plants have this slot */
  plants: number;
}

/** One plant's own figures for the month, for the "Savings by plant" table. null: the plant has no such figure. */
export interface PlantFigures {
  plantId: number;
  plantName: string;
  /** ₹, realised (null: no UPSLDC account, inputs or tariff for the month) */
  savingsRs: number | null;
  finalGridCostRs: number | null;
  solarCostRs: number | null;
  iexTotalRs: number | null;
  /** kVAh, from the plant's bill ToD rows (null: no bill or estimate) */
  consumptionKvah: number | null;
  billableKvah: number | null;
  /** ₹, the bill's net payable */
  netPayableRs: number | null;
}

export interface Consolidated {
  plantCount: number;
  /** each plant's figures, most savings first; plants with no savings last, in the order given */
  plants: PlantFigures[];
  savings: ConsolidatedSavings;
  bill: ConsolidatedBill;
  tod: TodTotal[];
  /** true when plants name the same slot with different hours: their rows are still added up, but this is flagged */
  hoursDiffer: boolean;
}

/** The realised savings of one plant (billSavings in realised-bill.ts, passed in so this module stays loadable by the tests). */
export type SavingsOf = (account: EnergyAccountRow[], inputs: RealisedInputs | null) => RealisedSavings;

const num = (v: number | null | undefined): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** A plant's ToD rows in the DISCOM's order (by number). Returns a copy. */
export function sortTod<T extends { tod: number }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => a.tod - b.tod);
}

/**
 * The cross-plant key of each ToD row, aligned with `rows`. The key is the slot's hours as two clock hours ("05 to 11" and
 * "5 hrs to 11 hrs" both → 5-11), and the occurrence within the plant, so a plant with two rows for the same hours keeps
 * them apart. Rows without readable hours fall back to their own number. Pass rows in the plant's own order.
 */
export function slotKeys(rows: readonly { tod: number; hours: string | null }[]): string[] {
  const seen = new Map<string, number>();
  return rows.map((r) => {
    const m = /(\d{1,2})\D+?(\d{1,2})/.exec(r.hours ?? '');
    const base = m ? `${Number(m[1])}-${Number(m[2])}` : `tod-${r.tod}`;
    const occ = seen.get(base) ?? 0;
    seen.set(base, occ + 1);
    return `${base}#${occ}`;
  });
}

export function consolidate(plants: PlantMonth[], savingsOf: SavingsOf): Consolidated {
  // ---- savings: a plant is in when it has an account, its inputs, and a priced result
  const fig = new Map<number, PlantFigures>(plants.map((p) => [p.plantId, {
    plantId: p.plantId, plantName: p.plantName, savingsRs: null, finalGridCostRs: null, solarCostRs: null, iexTotalRs: null,
    consumptionKvah: null, billableKvah: null, netPayableRs: null,
  }]));
  const sv = { included: [] as string[], missing: [] as string[], finalGridCostRs: 0, finalPriced: true, solarCostRs: 0, iexTotalRs: 0, savingsRs: 0, solarKwh: 0, iexSettledKwh: 0 };
  for (const p of plants) {
    const r = p.account.length && p.inputs ? savingsOf(p.account, p.inputs) : null;
    if (!r || r.savingsRs == null) { sv.missing.push(p.plantName); continue; }
    sv.included.push(p.plantName);
    Object.assign(fig.get(p.plantId)!, { savingsRs: r.savingsRs, finalGridCostRs: r.finalGridCostRs, solarCostRs: r.solarCostRs, iexTotalRs: r.iexTotalRs });
    sv.savingsRs += r.savingsRs;
    if (r.finalGridCostRs == null) sv.finalPriced = false; else sv.finalGridCostRs += r.finalGridCostRs;
    sv.solarCostRs += r.solarCostRs;
    sv.iexTotalRs += r.iexTotalRs;
    sv.solarKwh += r.solarKwh;
    sv.iexSettledKwh += r.iexSettledKwh;
  }
  const hasSavings = sv.included.length > 0;

  // ---- bill: a plant is in when its bill reading has a net payable amount
  const bill: ConsolidatedBill = { included: [], missing: [], netPayableRs: null };
  let netPayable = 0;
  for (const p of plants) {
    const net = p.discom?.reading.net_payable_rs;
    if (typeof net !== 'number') { bill.missing.push(p.plantName); continue; }
    bill.included.push(p.plantName);
    fig.get(p.plantId)!.netPayableRs = net;
    netPayable += net;
  }
  if (bill.included.length) bill.netPayableRs = netPayable;

  // ---- consumption by ToD slot, from each plant's bill rows. Plants do not number their slots alike (one may print the
  // same four windows as 5–8), so a slot is matched across plants by its hours, not by its number (see slotKeys).
  const bySlot = new Map<string, { tod: number; hours: Set<string>; consumptionKvah: number; billableKvah: number; amountRs: number; plants: number }>();
  for (const p of plants) {
    const rows = sortTod((p.discom?.tod ?? []) as BillTodIn[]);
    const keys = slotKeys(rows);
    if (rows.length) Object.assign(fig.get(p.plantId)!, {
      consumptionKvah: rows.reduce((a, t) => a + num(t.consumption_kvah), 0),
      billableKvah: rows.reduce((a, t) => a + num(t.billable_kvah), 0),
    });
    rows.forEach((t, i) => {
      const slot = bySlot.get(keys[i]!) ?? { tod: t.tod, hours: new Set<string>(), consumptionKvah: 0, billableKvah: 0, amountRs: 0, plants: 0 };
      slot.tod = Math.min(slot.tod, t.tod);
      if (t.hours) slot.hours.add(t.hours);
      slot.consumptionKvah += num(t.consumption_kvah);
      slot.billableKvah += num(t.billable_kvah);
      slot.amountRs += num(t.amount_rs);
      slot.plants += 1;
      bySlot.set(keys[i]!, slot);
    });
  }
  let hoursDiffer = false;
  const tod: TodTotal[] = [...bySlot.values()].sort((a, b) => a.tod - b.tod).map((s) => {
    if (s.hours.size > 1) hoursDiffer = true;
    return { tod: s.tod, hours: s.hours.size === 1 ? [...s.hours][0]! : null, consumptionKvah: s.consumptionKvah, billableKvah: s.billableKvah, amountRs: s.amountRs, plants: s.plants };
  });

  const order = [...fig.values()];
  const byPlant = order.map((f, i) => ({ f, i }))
    .sort((a, b) => (a.f.savingsRs == null ? 1 : 0) - (b.f.savingsRs == null ? 1 : 0)
      || (b.f.savingsRs ?? 0) - (a.f.savingsRs ?? 0) || a.i - b.i)
    .map((x) => x.f);

  return {
    plantCount: plants.length,
    plants: byPlant,
    savings: {
      included: sv.included, missing: sv.missing,
      finalGridCostRs: hasSavings && sv.finalPriced ? sv.finalGridCostRs : null,
      solarCostRs: sv.solarCostRs, iexTotalRs: sv.iexTotalRs,
      savingsRs: hasSavings ? sv.savingsRs : null,
      solarKwh: sv.solarKwh, iexSettledKwh: sv.iexSettledKwh,
    },
    bill,
    tod,
    hoursDiffer,
  };
}
