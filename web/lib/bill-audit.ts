// The audit: each figure printed on the DISCOM bill, next to what the app works out from the bill's other figures.
// The app's own formulas (bill-savings.ts) are the "application bill". A printed figure the app can't work out is
// listed as unchecked, not as a match.

import { billCharges, type BillHeaderIn, type BillSlot, type BillTodIn } from './bill-savings.ts';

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
export interface AuditReading extends BillHeaderIn {
  current_bill_rs: number | null;
  billable_demand_kva: number | null;
  fixed_rate_per_kva: number | null;
}

/** ₹ within 0.5% (or ₹1), the same tolerance the reconciliation uses. */
const moneyAgrees = (printed: number, app: number) => Math.abs(printed - app) <= Math.max(1, Math.abs(printed) * 0.005);
const rateAgrees = (printed: number, app: number) => Math.abs(printed - app) <= 0.01;

const n = (v: number | null | undefined) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

function row(key: string, label: string, unit: AuditRow['unit'], printed: number | null, app: number | null, note: string): AuditRow {
  if (printed == null) return { key, label, printed, app, unit, status: 'unchecked', note: 'not printed or not read' };
  if (app == null) return { key, label, printed, app, unit, status: 'unchecked', note };
  const ok = unit === 'rate' ? rateAgrees(printed, app) : moneyAgrees(printed, app);
  return { key, label, printed, app, unit, status: ok ? 'match' : 'mismatch', note };
}

/** The audit rows for a bill: its charges first, then each ToD slot's figures. Slots are compared when the app has them. */
export function auditBill(r: AuditReading, tod: BillTodIn[], slots: BillSlot[] | null): AuditRow[] {
  const c = r.energy_rs != null ? billCharges(r.energy_rs, r) : null;
  const rows: AuditRow[] = [];
  const bySlot = new Map((slots ?? []).map((s) => [s.tod, s]));
  const slotEnergy = slots ? slots.reduce((a, s) => a + s.gridRs, 0) : null;

  rows.push(row('energy', 'Energy charges', 'rs', r.energy_rs, slotEnergy,
    "the sum of each slot's billed units × its rate"));
  rows.push(row('fixed', 'Fixed charges', 'rs', r.fixed_rs,
    r.fixed_rate_per_kva != null && r.billable_demand_kva != null ? r.fixed_rate_per_kva * r.billable_demand_kva : null,
    'fixed rate × billable demand'));
  rows.push(row('minimum', 'Minimum charges', 'rs', r.minimum_rs, null, 'the app has no formula for minimum charges'));
  rows.push(row('excess_demand', 'Excess demand charges', 'rs', r.excess_demand_rs, null, 'the app has no formula for excess demand'));
  rows.push(row('low_pf', 'Low power factor surcharge', 'rs', r.low_pf_rs, null, 'the app has no formula for the low PF surcharge'));
  rows.push(row('fppa', 'FPPA surcharge', 'rs', r.fppa_rs, c ? c.fppaRs : null, 'FPPA % × (energy + fixed + minimum)'));
  rows.push(row('ed', 'Electricity duty', 'rs', r.ed_rs, c ? c.edRs : null, 'ED % × (energy + fixed + minimum + FPPA)'));
  rows.push(row('lpsc', 'Late payment surcharge', 'rs', r.lpsc_rs, null, 'the app has no formula for the late payment surcharge'));
  rows.push(row('current_bill', 'Current bill amount', 'rs', r.current_bill_rs, c ? c.totalRs - c.fppaRs : null,
    'the charges added up before FPPA: the bill prints FPPA separately, under the net payable'));
  rows.push(row('arrear', 'Total arrear', 'rs', r.arrear_rs, null, 'the app has no record of earlier arrears'));
  rows.push(row('rebate', 'Due date rebate', 'rs', r.rebate_rs != null ? Math.abs(r.rebate_rs) : null, c ? c.rebateRs : null,
    'rebate % × (energy + fixed + minimum + FPPA + ED)'));
  rows.push(row('net_payable', 'Net payable amount', 'rs', r.net_payable_rs,
    c ? c.totalRs + n(r.arrear_rs) + n(r.lpsc_rs) : null, 'current bill + arrears + late payment surcharge'));

  for (const t of tod) {
    const s = bySlot.get(t.tod);
    const k = (f: string) => `tod.${t.tod}.${f}`;
    rows.push(row(k('consumption_kvah'), `TOD-${t.tod} consumption kVAh`, 'kvah', t.consumption_kvah,
      s ? s.consumptionKvah : null, 'the consumption the app reads for this slot'));
    rows.push(row(k('billable_kvah'), `TOD-${t.tod} billable kVAh`, 'kvah', t.billable_kvah,
      s ? s.gridKvah : null, 'consumption less the open access set off'));
    rows.push(row(k('rate'), `TOD-${t.tod} rate`, 'rate', t.rate, null, 'the app takes the rate from the bill'));
    rows.push(row(k('amount'), `TOD-${t.tod} amount`, 'rs', t.amount_rs, s ? s.gridRs : null,
      'billable kVAh × the slot’s rate'));
  }
  return rows;
}

/** The audit's summary: how many checked figures match, and how many don't. */
export function auditSummary(rows: AuditRow[]): { checked: number; matched: number; mismatched: number } {
  const checked = rows.filter((r) => r.status !== 'unchecked').length;
  const matched = rows.filter((r) => r.status === 'match').length;
  return { checked, matched, mismatched: checked - matched };
}
