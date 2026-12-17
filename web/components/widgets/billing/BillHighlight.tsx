'use client';

// Click figures printed on the DISCOM bill (a savings figure, or a ToD slot's billable kVAh, rate or ₹) and the bill
// viewer marks each one, in yellow, on the page it is printed on. Clicking a marked figure again clears it. The figures'
// boxes come from the bill reader (raw.figures); the figures the app works out itself (IEX, solar, savings) are not
// printed on the bill, so they are not buttons.

import { createContext, useContext, useState, type ReactNode } from 'react';
import type { BillFigure, BillPage } from '@/lib/queries/bill-reading';
import type { AuditRow } from '@/lib/bill-audit';

export interface Selected { key: string; text: string }

interface Highlight {
  figures: BillFigure[];
  pages: BillPage[];
  /** The marked figures, in the order they were clicked */
  selected: Selected[];
  has: (key: string) => boolean;
  isOn: (key: string) => boolean;
  /** Marks the figure, or clears its mark when it is already marked */
  toggle: (key: string, text: string) => void;
  clear: () => void;
  /** The audit: each printed figure next to the app's figure, and whether they match */
  audit: AuditRow[];
  /** Whether the audit is shown on the bill */
  auditOn: boolean;
  toggleAudit: () => void;
}

const NONE: Highlight = {
  figures: [], pages: [], selected: [], has: () => false, isOn: () => false, toggle: () => {}, clear: () => {},
  audit: [], auditOn: false, toggleAudit: () => {},
};
const Ctx = createContext<Highlight>(NONE);

export function BillHighlightProvider({ figures, pages, audit = [], children }: {
  figures: BillFigure[]; pages: BillPage[]; audit?: AuditRow[]; children: ReactNode;
}) {
  const [selected, setSelected] = useState<Selected[]>([]);
  const [auditOn, setAuditOn] = useState(false);
  const keys = new Set(figures.map((f) => f.key));
  const value: Highlight = {
    figures,
    pages,
    audit,
    auditOn,
    toggleAudit: () => setAuditOn((on) => !on),
    selected,
    has: (key) => keys.has(key),
    isOn: (key) => selected.some((s) => s.key === key),
    toggle: (key, text) => setSelected((cur) => (
      cur.some((s) => s.key === key) ? cur.filter((s) => s.key !== key) : [...cur, { key, text }]
    )),
    clear: () => setSelected([]),
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useBillHighlight(): Highlight {
  return useContext(Ctx);
}

/** A figure's value on the bill: a button that marks it on the bill when the bill has a place for it, else plain text. */
export function BillFigureValue({ k, text, children }: { k: string; text: string; children: ReactNode }) {
  const { has, isOn, toggle } = useBillHighlight();
  if (!has(k)) return <>{children}</>;
  return (
    <button type="button" className="ecv-basis-btn" aria-pressed={isOn(k)}
      aria-label={`${figureLabel(k)}: show it on the bill`} onClick={() => toggle(k, text)}>{children}</button>
  );
}

const CHARGE_NAMES: Record<string, string> = {
  energy: 'Energy charges', fixed: 'Fixed charges', minimum: 'Minimum charges', excess_demand: 'Excess demand charges',
  low_pf: 'Low power factor surcharge', ed: 'Electricity duty', lpsc: 'Late payment surcharge',
  current_bill: 'Current bill amount', fppa: 'FPPA surcharge', arrear: 'Total arrear', rebate: 'Due date rebate',
  net_payable: 'Net payable amount',
};
const SLOT_NAMES: Record<string, string> = { consumption_kvah: 'consumption kVAh', billable_kvah: 'billable kVAh', rate: 'rate', amount: 'amount' };

/** A figure key as the bill prints it: "net_payable" → "Net payable amount", "tod.2.rate" → "TOD-2 rate". */
export function figureLabel(key: string): string {
  const m = /^tod\.(\d+)\.(consumption_kvah|billable_kvah|rate|amount)$/.exec(key);
  if (m) return `TOD-${m[1]} ${SLOT_NAMES[m[2]!]}`;
  return CHARGE_NAMES[key] ?? key;
}
