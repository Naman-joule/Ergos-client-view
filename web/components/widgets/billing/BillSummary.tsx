import type { DiscomBill } from '@/lib/queries/bill-reading';
import { calculateBill, oaFromSavings, type CalcLine } from '@/lib/bill-calc';
import { inr, rupeeParts, rupees } from '@/lib/format';
import { formatDate } from '@/lib/time';
import { Chip } from '@/components/ui/Chip';
import { BillFigureValue } from './BillHighlight';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthFull = (m: string) => `${FULL[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const monthShort = (m: string) => `${MON[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const shown = (l: CalcLine) => l.printed ?? l.calc;
const money = (v: number) => (v < 0 ? `−${rupees(-v, 2)}` : rupees(v, 2));

/** Lines of the summary, in the bill's order; a nil charge is left out. Totals are drawn bold. */
const TOTALS = new Set(['current_bill', 'net_payable']);
const SKIP = new Set(['other_adjustment', 'payable_before_due']);

/**
 * The DISCOM bill at a glance, for the top of the savings and bill page: net payable, what is due before the due date,
 * and the bill's charges line by line. The figures are the bill's own (as printed, or as worked out for an estimate),
 * from the same calculation as the full bill below, so the two always agree.
 */
export function BillSummary({ bill }: { bill: DiscomBill }) {
  const r = bill.reading;
  const s = bill.savings;
  const est = bill.basis === 'estimate';
  const c = r.kind === 'oa_adjustment' && bill.tod.length
    ? calculateBill(r, bill.tod, { estimated: est, oa: s ? oaFromSavings(s) : [] })
    : null;
  const find = (k: string) => c ? [...c.arrears, ...c.charges, ...c.adjustments, ...c.details].find((l) => l.key === k) : undefined;
  const lineVal = (k: string) => { const l = find(k); return l ? shown(l) : null; };
  const net = r.net_payable_rs ?? lineVal('net_payable') ?? s?.actual.totalRs ?? null;
  const beforeDue = lineVal('payable_before_due');
  const gridKvah = s ? s.slots.reduce((a, x) => a + x.billGridKvah, 0) : null;
  const lines = c
    ? [...c.charges.flatMap((l) => (l.key === 'fixed' ? [l, ...c.adjustments] : [l])), ...c.arrears, ...c.details]
      .filter((l) => !SKIP.has(l.key) && (l.status === 'mismatch' || (shown(l) ?? 0) !== 0 || l.key === 'arrear'))
    : [];
  // the bill's own order puts FPPA after fixed charges; here it follows the current bill amount, as the DISCOM adds it
  const ordered = [
    ...lines.filter((l) => !['fppa', 'arrear', 'net_payable', 'rebate'].includes(l.key)),
    ...lines.filter((l) => l.key === 'fppa'),
    ...lines.filter((l) => l.key === 'arrear' && (shown(l) ?? 0) !== 0),
    ...lines.filter((l) => l.key === 'net_payable'),
    ...lines.filter((l) => l.key === 'rebate'),
  ];
  const sub = est
    ? <>{bill.estimate ? `${bill.estimate.meterDays} days metered${bill.estimate.projectedDays > 0 ? ', projected to the month' : ''}` : 'Estimated'}{gridKvah != null ? ` · ${inr(gridKvah)} kVAh billed from the grid` : ''}</>
    : <>{r.bill_no ? `Bill ${r.bill_no}` : 'Bill'}{r.bill_date ? ` · dated ${formatDate(r.bill_date)}` : ''}{gridKvah != null ? ` · ${inr(gridKvah)} kVAh from the grid` : ''}</>;
  const sum = c?.summary;
  const chip = est
    ? <Chip lg tone="warning">Estimated · no bill yet</Chip>
    : r.status === 'needs_review' ? <Chip lg tone="warning">Needs review</Chip>
    : sum && sum.mismatched ? <Chip lg tone="warning">{sum.mismatched} of {sum.checked} figures differ</Chip>
    : sum ? <Chip lg tone="accent">All {sum.checked} figures agree</Chip>
    : <Chip lg>As read</Chip>;
  const parts = net != null ? rupeeParts(net) : null;

  return (
    <section className="eg-glass ecv-card ecv-sb-bill" aria-label="DISCOM bill">
      <div className="eg-card__head">
        <div>
          <h2 className="eg-card__title">DISCOM bill · {monthFull(r.consumption_month)}</h2>
          <p className="eg-card__sub">{sub}</p>
        </div>
        <div className="eg-row">{chip}</div>
      </div>
      <div className="ecv-sb-bill__body">
        <div className="ecv-sb-bill__head">
          <div className="eg-overline">Net payable</div>
          {parts
            ? <div className="ecv-sb-big"><BillFigureValue k="net_payable" text={rupees(net!, 2)}>{parts.whole}<span>{parts.paise}</span></BillFigureValue></div>
            : <div className="ecv-sb-big">—</div>}
          {beforeDue != null && (net == null || Math.abs(beforeDue - net) >= 1) ? <p className="ecv-sb-muted">{rupees(beforeDue, 2)} if paid before the due date</p> : null}
          {s ? (
            <div className="ecv-sb-allin">
              <div><span>All-in for {monthShort(r.consumption_month)}</span><b>{rupees(s.actualTotalRs)}</b></div>
              <p>Grid {rupees(s.actual.totalRs)} + IEX {rupees(s.iex.totalRs)} + solar {rupees(s.solar.costRs)}</p>
            </div>
          ) : null}
        </div>
        {ordered.length ? (
          <dl className="ecv-sb-lines">
            {ordered.map((l) => {
              const v = shown(l);
              const label = l.key === 'fixed' && r.billable_demand_kva != null && r.fixed_rate_per_kva != null
                ? `Fixed · ${inr(r.billable_demand_kva)} kVA × ₹${r.fixed_rate_per_kva}`
                : l.key === 'rebate' ? l.label.replace('Due date rebate', 'Due-date rebate') : l.label;
              const text = v == null ? '—' : l.key === 'rebate' ? `−${rupees(Math.abs(v), 2)}` : money(v);
              return (
                <div key={l.key} className={TOTALS.has(l.key) ? 'is-total' : undefined}>
                  <dt>{label}</dt>
                  <dd>{l.printed != null ? <BillFigureValue k={l.key} text={text}>{text}</BillFigureValue> : text}</dd>
                </div>
              );
            })}
          </dl>
        ) : <p className="ecv-sb-muted">This bill isn’t an open access adjustment bill, so its charges aren’t broken down here.</p>}
      </div>
    </section>
  );
}
