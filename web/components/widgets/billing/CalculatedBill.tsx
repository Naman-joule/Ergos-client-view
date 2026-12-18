// The DISCOM bill recalculated from its own printed figures, in the bill's own layout (lib/bill-calc.ts). Each figure
// the app can work out shows a tick when it agrees with the bill, or the app's figure beside it when it doesn't; the
// printed figures the bill reader located can be marked on the scan. A month with no bill yet shows the estimate in
// the same layout.

import type { DiscomBill } from '@/lib/queries/bill-reading';
import { calculateBill, oaFromSavings, sumWorking, type CalcLine, type CalcSlot } from '@/lib/bill-calc';
import { inr } from '@/lib/format';
import { STU_LOSS, pctLabel } from '@/lib/settled';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { BillFigureValue } from './BillHighlight';
import { CalcHover, type CalcHoverData } from './CalcHover';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLabel = (m: string) => `${MON[Number(m.slice(5, 7)) - 1]}-${m.slice(0, 4)}`;

const DP: Record<CalcLine['unit'], number> = { rs: 2, kvah: 3, kwh: 3, rate: 3, pct: 0 };
const fmt = (l: CalcLine, v: number) => (l.unit === 'pct' ? `${inr(v, 0)}%` : inr(v, DP[l.unit]));
/** what the bill shows for a line: as printed, or (for an estimate, or a figure the bill doesn't print) as worked out */
const shown = (l: CalcLine) => l.printed ?? l.calc;
/** the hover (CalcHover): what the figure is, the values its calculation takes, and how it compares with the bill */
const tip = (l: CalcLine): string => {
  const d: CalcHoverData = { title: l.label, w: l.working, rule: l.working ? undefined : l.formula || undefined };
  if (l.status === 'estimated') d.bill = { text: 'Estimated: no bill has been issued yet', ok: true };
  else if (l.printed != null && l.calc != null) {
    d.bill = l.status === 'match'
      ? { text: `✓ The bill prints ${fmt(l, l.printed)}: it agrees`, ok: true }
      : { text: `The bill prints ${fmt(l, l.printed)}: a difference of ${fmt(l, Math.abs(l.printed - l.calc))}`, ok: false };
  } else if (l.printed != null && !l.working) d.bill = { text: `As printed on the bill: ${fmt(l, l.printed)}`, ok: true };
  return JSON.stringify(d);
};

/** One figure in a table cell: the bill's value, a tick when the app agrees, the app's value under it when it doesn't.
 *  `also`: figures of the bill's own arithmetic that the sheet's layout has no column for, noted here when they differ. */
function Fig({ l, mark = true, calcLabel = 'app', also = [] }: { l: CalcLine; mark?: boolean; calcLabel?: string; also?: CalcLine[] }) {
  const v = shown(l);
  if (v == null) return <span className="eg-muted">—</span>;
  const text = fmt(l, v);
  return (
    <span className={`ecv-calc__fig ecv-calc__fig--${l.status}`} data-calc={tip(l)}>
      <span className="nowrap">
        {mark && l.printed != null ? <BillFigureValue k={l.key} text={text}>{text}</BillFigureValue> : text}
        <span className="ecv-calc__ok" aria-label={l.status === 'match' ? 'agrees with the bill' : undefined}>{l.status === 'match' ? '✓' : ''}</span>
      </span>
      {l.status === 'mismatch' && l.calc != null ? <small className="ecv-calc__app">{calcLabel} {fmt(l, l.calc)}</small> : null}
      {also.filter((a) => a.status === 'mismatch' && a.calc != null).map((a) => (
        <small key={a.key} className="ecv-calc__app" data-calc={tip(a)}>bill’s rule: {a.label.replace(/^TOD-\d+( \([^)]*\))? /, '')} {fmt(a, a.calc!)}</small>
      ))}
    </span>
  );
}

function Diff({ l }: { l: CalcLine }) {
  if (l.status === 'estimated' || l.printed == null || l.calc == null) return <span className="eg-muted">—</span>;
  const d = l.printed - l.calc;
  if (l.status === 'match') return <span className="ecv-calc__ok">✓{Math.abs(d) >= 0.005 ? ` ${d > 0 ? '+' : '−'}${inr(Math.abs(d), 2)}` : ''}</span>;
  return <b className="ecv-calc__bad">{d > 0 ? '+' : '−'}{inr(Math.abs(d), DP[l.unit])}</b>;
}

type Totals = ReturnType<typeof calculateBill>['totals'];
interface Col { head: string; sub: string; get: (s: CalcSlot) => CalcLine; total: keyof Totals; dp?: number; calcLabel?: string; also?: (s: CalcSlot) => CalcLine[] }
/** The consumption table in the layout of the Open Access Savings sheet: this month's consumption (A), the IEX (B) and
 *  solar (C) bought in the OA month, each loss and their total (D), the units available for adjustment (E = B + C − D,
 *  and F = E ÷ PF in kVAh), the billable consumption (A − F), the grid tariff and the amount. */
const columns = (stu: string, loss: string): Col[] => [
  { head: 'Monthly consumption units (A)', sub: 'kVAh', get: (s) => s.consumptionKvah, total: 'consumptionKvah' },
  { head: 'IEX units (B)', sub: 'kWh', get: (s) => s.iexKwh, total: 'iexKwh' },
  { head: 'Solar units (C)', sub: 'kWh', get: (s) => s.solarKwh, total: 'solarKwh' },
  { head: 'CTU losses on IEX units', sub: 'kWh, variable', get: (s) => s.ctuLossKwh, total: 'ctuLossKwh' },
  { head: 'STU losses', sub: `kWh, ${stu} on IEX and solar`, get: (s) => s.stuLossKwh, total: 'stuLossKwh' },
  { head: 'Line loss', sub: `kWh, ${loss} on IEX and solar`, get: (s) => s.wheelingLossKwh, total: 'wheelingLossKwh' },
  { head: 'Total loss (D)', sub: 'kWh', get: (s) => s.totalLossKwh, total: 'totalLossKwh' },
  { head: 'Units available for adjustment', sub: 'kWh, E = B + C − D', get: (s) => s.oaAvailableKwh, total: 'availableKwh', calcLabel: 'UPSLDC', also: (s) => [s.availableKwh] },
  { head: 'Units available for adjustment', sub: 'kVAh, F = E ÷ PF', get: (s) => s.oaAvailableKvah, total: 'availableKvah', calcLabel: 'UPSLDC', also: (s) => [s.availableKvah] },
  { head: 'Billable consumption', sub: 'kVAh, A − F', get: (s) => s.billableKvah, total: 'billableKvah', also: (s) => [s.extraPrevKvah, s.adjustedKvah] },
];

/** the hover on a total: the column's figures added up */
const colTip = (head: string, slots: CalcSlot[], get: (s: CalcSlot) => CalcLine) => {
  const unit = get(slots[0]!).unit;
  const w = sumWorking(`${head} = the slots added up`, slots.map((s) => [s.label, shown(get(s))]), unit === 'rs' ? 'rs' : unit === 'kvah' ? 'kvah' : 'kwh');
  return w ? JSON.stringify({ title: `${head}, total`, w } satisfies CalcHoverData) : undefined;
};

/** Where the bill adjusts less than F (OA beyond the slot's consumption in the OA month, or beyond this month's): what it adjusted. */
function Adjusted({ s }: { s: CalcSlot }) {
  const f = shown(s.availableKvah); const a = shown(s.adjustedKvah); const x = shown(s.extraPrevKvah);
  if (f == null || a == null || Math.abs(f - a) <= 1) return null;
  return <small className="ecv-sub" data-calc={tip(s.adjustedKvah)}>adjusted {inr(a, 3)}{x ? ` · extra OA ${inr(x, 3)}` : ''}</small>;
}

/** The bill-details rows: the charges with FPPA straight after fixed charges, then arrears and the totals. A charge
 *  that is nil on the bill (late payment surcharge, excess demand …) is left out, unless the app's figure differs. */
function detailRows(c: ReturnType<typeof calculateBill>): CalcLine[] {
  const rows = c.charges.flatMap((l) => (l.key === 'fixed' ? [l, ...c.adjustments] : [l]));
  return [...rows, ...c.arrears, ...c.details].filter((l) => l.status === 'mismatch' || (shown(l) ?? 0) !== 0);
}

export function CalculatedBill({ bill }: { bill: DiscomBill }) {
  const r = bill.reading;
  if (r.kind !== 'oa_adjustment' || !bill.tod.length) return null;
  const est = bill.basis === 'estimate';
  const c = calculateBill(r, bill.tod, { estimated: est, oa: bill.savings ? oaFromSavings(bill.savings) : [] });
  const oa = r.oa_month ? monthLabel(r.oa_month) : 'the OA month';
  const cons = monthLabel(r.consumption_month);
  const s = c.summary;
  const chip = est
    ? <Chip tone="warning">Estimated · no bill yet</Chip>
    : s.mismatched
      ? <Chip tone="warning">{s.mismatched} of {s.checked} figures differ</Chip>
      : <Chip tone="accent">All {s.checked} figures agree</Chip>;
  const p = c.oaCheck;
  const pChip = est || !p.checked ? null : p.matched === p.checked
    ? <Chip tone="accent">Units available match UPSLDC in all {p.checked} slots</Chip>
    : <Chip tone="warning">Units available differ from UPSLDC in {p.checked - p.matched} of {p.checked} slots</Chip>;
  const cols = columns(pctLabel(bill.savings?.stu ?? STU_LOSS), c.lineLossPct != null ? `${+c.lineLossPct.toFixed(2)}%` : 'line loss %');
  const sub = est
    ? <>The bill the DISCOM should issue for {cons}, in its own layout, worked out from metered demand, UPSLDC and the latest bill’s rates · {chip}</>
    : <>Each figure on the bill worked out again from the bill’s other figures{r.bill_no ? <> · bill no. {r.bill_no}</> : null} · {chip}{pChip ? <> {pChip}</> : null}</>;

  return (
    <Card title={est ? 'Estimated DISCOM bill' : 'DISCOM bill, recalculated'} sub={sub}>
      <CalcHover><div className="ecv-calc">
        <dl className="ecv-calc__meta">
          <div><dt>OA purchase month</dt><dd>{oa}</dd></div>
          <div><dt>Consumption month</dt><dd>{cons}</dd></div>
          <div><dt>Line loss</dt><dd>{c.lineLossPct != null ? `${inr(c.lineLossPct, 2)}%` : '—'}</dd></div>
          <div><dt>Power factor</dt><dd>{c.powerFactor != null ? inr(c.powerFactor, 3) : '—'}</dd></div>
          <div><dt>OA utilisation factor</dt><dd>{c.utilisationPct != null ? `${inr(c.utilisationPct, 2)}%` : '—'}</dd></div>
          <div><dt>kWh equivalent</dt><dd>{c.kwhEquivalent != null ? inr(c.kwhEquivalent, 0) : '—'}</dd></div>
        </dl>

        <h4 className="ecv-calc__h">Open access savings, by ToD slot</h4>
        <div className="ecv-table-wrap">
          <table className="ecv-table ecv-table--compact ecv-calc__table ecv-calc__table--wide ecv-calc__sheet">
            <thead>
              <tr>
                <th className="ecv-calc__stick">TOD</th>
                {cols.map((col, i) => <th key={i} className="num">{col.head}<small className="ecv-sub">{col.sub}</small></th>)}
                <th className="num">Grid tariff<small className="ecv-sub">₹/kVAh</small></th>
                <th className="num">Amount<small className="ecv-sub">₹, billable × tariff</small></th>
              </tr>
            </thead>
            <tbody>
              {c.slots.map((sl) => (
                <tr key={sl.tod}><td className="nowrap ecv-calc__stick">{sl.label}</td>
                  {cols.map((col, i) => <td key={i} className="num"><Fig l={col.get(sl)} calcLabel={col.calcLabel} also={col.also?.(sl)} />{col.total === 'billableKvah' ? <Adjusted s={sl} /> : null}</td>)}
                  <td className="num"><Fig l={sl.rate} />{sl.slabPct.printed != null || sl.slabPct.calc != null
                    ? <small className="ecv-sub">{fmt(sl.slabPct, (sl.slabPct.printed ?? sl.slabPct.calc)!)} ToD</small> : null}</td>
                  <td className="num"><Fig l={sl.amount} /></td></tr>
              ))}
            </tbody>
            <tfoot>
              <tr><td className="ecv-calc__stick">Total</td>
                {cols.map((col, i) => { const v = c.totals[col.total]; return <td key={i} className="num" data-calc={colTip(col.head, c.slots, col.get)}>{v != null ? inr(v, col.dp ?? 3) : '—'}</td>; })}
                <td />
                <td className="num" data-calc={colTip('Amount', c.slots, (sl) => sl.amount)}>{c.totals.amountRs != null ? inr(c.totals.amountRs, 2) : '—'}</td></tr>
            </tfoot>
          </table>
        </div>
        {!bill.savings ? <p className="eg-card__sub">IEX, solar and their losses need {oa}’s UPSLDC energy account, which isn’t loaded.</p> : null}

        <h4 className="ecv-calc__h">Other charges and bill details</h4>
        <div className="ecv-table-wrap">
          <table className="ecv-table ecv-table--compact ecv-calc__table">
            <thead><tr><th>Bill details, ₹</th><th className="num">{est ? 'Estimated' : 'Printed'}</th>{est ? null : <><th className="num">Calculated</th><th className="num">Difference</th></>}</tr></thead>
            <tbody>
              {detailRows(c).map((l) => (
                <tr key={l.key} data-calc={tip(l)} className={l.status === 'mismatch' ? 'ecv-calc__row--bad' : l.key === 'current_bill' || l.key === 'net_payable' ? 'ecv-calc__row--total' : undefined}>
                  <td>{l.label}<small className="ecv-sub ecv-calc__how">{l.calc == null ? l.formula || 'as printed, not recalculated' : l.formula}</small></td>
                  <td className="num">{est
                    ? (l.calc != null ? fmt(l, l.calc) : l.printed != null ? fmt(l, l.printed) : '—')
                    : l.printed != null ? <BillFigureValue k={l.key} text={fmt(l, l.printed)}>{fmt(l, l.printed)}</BillFigureValue> : <span className="eg-muted">—</span>}</td>
                  {est ? null : <><td className="num">{l.calc != null ? fmt(l, l.calc) : <span className="eg-muted">—</span>}</td><td className="num"><Diff l={l} /></td></>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="eg-card__sub ecv-footnote">
          {est
            ? <>No bill has been issued for {cons} yet, so these figures are the app’s estimate, laid out as the DISCOM prints its open access adjustment bill.</>
            : <>Each figure is worked out from the bill’s other printed figures, so a wrong figure shows on its own line. ✓ = within ₹1 (or 0.01%), 1 kVAh (or 0.1%) and ₹0.01 a unit.
              IEX, solar and the CTU and STU losses are {oa}’s trades and UPSLDC energy account for the slot; the line loss is the bill’s, on what reaches the periphery.
              The units available for adjustment (E and F) are the bill’s, checked against that account (IEX + solar − total loss): ✓ within 0.5%; where they differ, UPSLDC’s figure shows under the bill’s.
              Where the bill adjusts less than F, the billable consumption notes what it adjusted: OA beyond the slot’s consumption in {oa} (extra OA) isn’t adjusted, and nor is OA beyond this month’s. A slot’s unused units may be credited to another slot.
              Minimum, excess demand, low power factor and late payment charges, and arrears, are shown as printed.</>}
        </p>
      </div></CalcHover>
    </Card>
  );
}
