// Adds up the open access table's figures across plants, slot by slot, so "All plants" shows the same table as one plant.
// Every figure is a CalcLine; a total is the sum of the plants' shown figures (printed where the bill has one, else worked
// out), and null unless every plant has it. The grid tariff is a rate, so it is worked out again from the totals (amount
// ÷ billable units), not added up. Pure, so the node:test suite can load it.

import type { CalcLine, CalcSlot } from './bill-calc.ts';

const isLine = (v: unknown): v is CalcLine => typeof v === 'object' && v !== null && 'unit' in v && 'status' in v;
const shownOf = (l: CalcLine) => l.printed ?? l.calc;

/** One figure across plants: the sum of their shown values, null unless every plant has one. */
export function sumLine(lines: CalcLine[]): CalcLine {
  const first = lines[0]!;
  const vals = lines.map(shownOf);
  const calc = vals.length && vals.every((v): v is number => v != null) ? vals.reduce((a, v) => a + v, 0) : null;
  return { key: first.key, label: first.label, unit: first.unit, printed: null, calc, status: 'unchecked', formula: 'the plants added up' };
}

/** Every figure of a record (a slot or a row of the reconciliation) summed across plants. Other fields keep the first plant's. */
export function sumRecord<T>(items: T[]): T {
  const first = items[0] as Record<string, unknown>;
  const out: Record<string, unknown> = { ...first };
  for (const k of Object.keys(first)) {
    if (isLine(first[k])) out[k] = sumLine(items.map((it) => (it as Record<string, unknown>)[k] as CalcLine));
  }
  return out as T;
}

/** A slot across plants. The ToD % isn't added up (it isn't a quantity); the tariff is the weighted rate. */
export function sumSlot(slots: CalcSlot[]): CalcSlot {
  const out = sumRecord(slots);
  const first = slots[0]!;
  out.slabPct = { ...first.slabPct, printed: null, calc: null, status: 'unchecked', formula: '' };
  const amount = shownOf(out.amount), billable = shownOf(out.billableKvah);
  out.rate = {
    ...first.rate, printed: null, status: 'unchecked', formula: 'amount ÷ billable units, the plants together',
    calc: amount != null && billable != null && billable > 0 ? amount / billable : null,
  };
  return out;
}
