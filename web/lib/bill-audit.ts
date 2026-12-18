// The audit: each figure printed on the DISCOM bill, next to what the app works out from the bill's other figures.
// The app's own formulas (bill-savings.ts) are the "application bill". A printed figure the app can't work out is
// listed as unchecked, not as a match.

import type { BillSlot, BillTodIn } from './bill-savings.ts';
import { calculateBill, moneyAgrees, type BillCalcReading, type CalcLine } from './bill-calc.ts';

export type AuditStatus = 'match' | 'mismatch' | 'unchecked';

export interface AuditRow {
  /** the figure's key on the bill, as the reader gives it: energy, fppa, tod.2.billable_kvah … */
  key: string;
  label: string;
  printed: number | null;
  /** what the app works out from the bill's other figures; null when it has no formula for this figure */
  app: number | null;
  unit: 'rs' | 'kvah' | 'rate';
  status: AuditStatus;
  /** how the app worked it out, or why this figure isn't checked */
  note: string;
}

/** The bill's header figures the audit reads (the reading row carries these, plus the fields below). */
export type AuditReading = BillCalcReading;

function row(key: string, label: string, unit: AuditRow['unit'], printed: number | null, app: number | null, note: string): AuditRow {
  if (printed == null) return { key, label, printed, app, unit, status: 'unchecked', note: 'not printed or not read' };
  if (app == null) return { key, label, printed, app, unit, status: 'unchecked', note };
  const ok = unit === 'rate' ? Math.abs(printed - app) <= 0.01 : moneyAgrees(printed, app);
  return { key, label, printed, app, unit, status: ok ? 'match' : 'mismatch', note };
}

/** A line of the recalculated bill (bill-calc.ts) as an audit row. */
const fromLine = (l: CalcLine, label = l.label): AuditRow => {
  const unit = l.unit === 'rate' ? 'rate' : 'rs';
  if (l.printed == null) return { key: l.key, label, printed: null, app: l.calc, unit, status: 'unchecked', note: 'not printed or not read' };
  if (l.calc == null) return { key: l.key, label, printed: l.printed, app: null, unit, status: 'unchecked', note: `the app has no formula for ${label.toLowerCase()}` };
  return { key: l.key, label, printed: l.printed, app: l.calc, unit, status: l.status === 'match' ? 'match' : 'mismatch', note: l.formula };
};

/**
 * The audit rows for a bill: its charges first, then each ToD slot's figures. The charges and each slot's rate and
 * amount are recalculated from the bill's own figures (the same lines as the recalculated bill); a slot's consumption
 * and billable units are compared with the app's own settlement when it has one.
 */
export function auditBill(r: AuditReading, tod: BillTodIn[], slots: BillSlot[] | null): AuditRow[] {
  const bill = calculateBill(r, tod);
  const line = (key: string) => [...bill.charges, ...bill.adjustments, ...bill.details, ...bill.arrears].find((l) => l.key === key)!;
  const bySlot = new Map((slots ?? []).map((s) => [s.tod, s]));
  const rows: AuditRow[] = [];

  for (const key of ['energy', 'fixed', 'minimum', 'excess_demand', 'low_pf', 'fppa', 'ed', 'lpsc', 'current_bill', 'arrear', 'rebate', 'net_payable']) {
    const l = line(key);
    rows.push(fromLine(l, l.label.replace(/ @.*$/, '')));
  }

  for (const t of tod) {
    const s = bySlot.get(t.tod);
    const c = bill.slots.find((x) => x.tod === t.tod)!;
    const k = (f: string) => `tod.${t.tod}.${f}`;
    rows.push(row(k('consumption_kvah'), `TOD-${t.tod} consumption kVAh`, 'kvah', t.consumption_kvah,
      s ? s.consumptionKvah : null, 'the consumption the app reads for this slot'));
    rows.push(row(k('billable_kvah'), `TOD-${t.tod} billable kVAh`, 'kvah', t.billable_kvah,
      s ? s.gridKvah : null, 'consumption less the open access set off'));
    rows.push(fromLine(c.rate, `TOD-${t.tod} rate`));
    rows.push(fromLine(c.amount, `TOD-${t.tod} amount`));
  }
  return rows;
}

/** The audit's summary: how many checked figures match, and how many don't. */
export function auditSummary(rows: AuditRow[]): { checked: number; matched: number; mismatched: number } {
  const checked = rows.filter((r) => r.status !== 'unchecked').length;
  const matched = rows.filter((r) => r.status === 'match').length;
  return { checked, matched, mismatched: checked - matched };
}
