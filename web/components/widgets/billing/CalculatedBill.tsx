// The DISCOM bill recalculated from its own printed figures, in the bill's own layout (lib/bill-calc.ts). Each figure
// the app can work out shows a tick when it agrees with the bill, or the app's figure beside it when it doesn't; the
// printed figures the bill reader located can be marked on the scan. A month with no bill yet shows the estimate in
// the same layout. The open access table (OaTable) is also used for "All plants", with the plants' figures added up.

import type { DiscomBill } from '@/lib/queries/bill-reading';
import { calculateBill, oaFromSavings, sumWorking, type CalcLine, type CalcSlot, type CalcUnit, type Working } from '@/lib/bill-calc';
import { sumRecord, sumSlot } from '@/lib/oa-sum';
import { slotKeys, sortTod } from '@/lib/consolidated-billing';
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
interface Tail { head: string; sub: string; get: (s: CalcSlot) => CalcLine; total: keyof Totals; dp?: number; calcLabel?: string; also?: (s: CalcSlot) => CalcLine[] }
/** After the reconciliation: the total loss (D), the units available for adjustment (E, and F in kVAh), the billable
 *  consumption (A − F). Each shows the bill's printed figure, with the app's figure beside it where they differ. */
const tailColumns: Tail[] = [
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

/** One slot's row of the reconciliation: the units from procurement or generation, through each loss, to the net units. */
export interface Recon {
  consumption: CalcLine;
  iexB: CalcLine; iexCtu: CalcLine; iexStu: CalcLine; iexWheel: CalcLine; iexNet: CalcLine;
  solarC: CalcLine; solarStu: CalcLine; solarWheel: CalcLine; solarNet: CalcLine;
}
type ReconKey = keyof Recon;
interface ReconCol { key: ReconKey; head: string; sub: string }
interface ReconGroup { head: string; cols: ReconCol[] }

/** A figure the app works out here (not printed on the bill): shown without a tick, its formula on hover. */
const derived = (key: string, label: string, unit: CalcUnit, value: number | null, formula: string,
  parts?: { expr: string; inputs: [string, string][]; result: string }): CalcLine => {
  const working = parts && value != null ? W(parts.expr, parts.inputs, parts.result) : undefined;
  return { key, label, unit, printed: null, calc: value, status: 'unchecked', formula, working };
};
const W = (expr: string, inputs: [string, string][], result: string): Working =>
  ({ expr, inputs: inputs.map(([name, value]) => ({ name, value })), result });
const kwhTxt = (v: number | null) => (v == null ? '?' : `${inr(v, 3)} kWh`);

/** The loss split between a slot's IEX and solar. The STU loss is one rate on both, so it is worked out for each on its
 *  own (units × STU %); the line loss is on what remains of each, at the bill's line loss %. Null wherever the slot has
 *  no UPSLDC data. */
function reconcile(sl: CalcSlot, bill: DiscomBill, lossPct: number | null, stuLabel: string, lossLabel: string): Recon {
  const b = shown(sl.iexKwh), ctu = shown(sl.ctuLossKwh), a = shown(sl.iexAfterCtuKwh);
  const c = shown(sl.solarKwh);
  // the STU rate on each source on its own: IEX after CTU × STU %, and solar × STU %
  const stuRate = bill.savings?.stu ?? STU_LOSS;
  const stuIex = a != null ? a * stuRate : null;
  const stuSolar = c != null ? c * stuRate : null;
  const wheelIex = stuIex != null && a != null && lossPct != null ? ((a - stuIex) * lossPct) / 100 : null;
  const wheelSolar = stuSolar != null && c != null && lossPct != null ? ((c - stuSolar) * lossPct) / 100 : null;
  const netIex = b != null && ctu != null && stuIex != null && wheelIex != null ? b - ctu - stuIex - wheelIex : null;
  const netSolar = c != null && stuSolar != null && wheelSolar != null ? c - stuSolar - wheelSolar : null;
  return {
    consumption: sl.consumptionKvah,
    iexB: sl.iexKwh,
    iexCtu: sl.ctuLossKwh,
    iexStu: derived(`${sl.tod}.iex_stu`, `${sl.label} IEX STU loss`, 'kwh', stuIex, `IEX after CTU × ${stuLabel} STU loss`,
      { expr: 'IEX STU loss = IEX after CTU × STU %', inputs: [['IEX after CTU (A)', kwhTxt(a)], ['STU loss %', stuLabel]], result: kwhTxt(stuIex) }),
    iexWheel: derived(`${sl.tod}.iex_wheel`, `${sl.label} IEX line loss`, 'kwh', wheelIex, `(IEX after CTU − IEX STU loss) × ${lossLabel} line loss`,
      { expr: 'IEX line loss = (IEX after CTU − IEX STU loss) × line loss %', inputs: [['IEX after CTU (A)', kwhTxt(a)], ['IEX STU loss', kwhTxt(stuIex)], ['Line loss %', lossLabel]], result: kwhTxt(wheelIex) }),
    iexNet: derived(`${sl.tod}.iex_net`, `${sl.label} IEX net units`, 'kwh', netIex, 'IEX purchased − CTU − STU − line loss',
      { expr: 'IEX net units = purchased − CTU − STU − line loss', inputs: [['Purchased (B)', kwhTxt(b)], ['CTU loss', kwhTxt(ctu)], ['STU loss', kwhTxt(stuIex)], ['Line loss', kwhTxt(wheelIex)]], result: kwhTxt(netIex) }),
    solarC: sl.solarKwh,
    solarStu: derived(`${sl.tod}.solar_stu`, `${sl.label} solar STU loss`, 'kwh', stuSolar, `solar generated × ${stuLabel} STU loss`,
      { expr: 'Solar STU loss = solar generated × STU %', inputs: [['Solar generated (C)', kwhTxt(c)], ['STU loss %', stuLabel]], result: kwhTxt(stuSolar) }),
    solarWheel: derived(`${sl.tod}.solar_wheel`, `${sl.label} solar line loss`, 'kwh', wheelSolar, `(solar − solar STU loss) × ${lossLabel} line loss`,
      { expr: 'Solar line loss = (solar − solar STU loss) × line loss %', inputs: [['Solar generated (C)', kwhTxt(c)], ['Solar STU loss', kwhTxt(stuSolar)], ['Line loss %', lossLabel]], result: kwhTxt(wheelSolar) }),
    solarNet: derived(`${sl.tod}.solar_net`, `${sl.label} solar net units`, 'kwh', netSolar, 'solar generated − STU − line loss',
      { expr: 'Solar net units = generated − STU − line loss', inputs: [['Generated (C)', kwhTxt(c)], ['STU loss', kwhTxt(stuSolar)], ['Line loss', kwhTxt(wheelSolar)]], result: kwhTxt(netSolar) }),
  };
}

/** The reconciliation's column groups, in sequence: consumption; IEX from purchase to net units; solar from generation to net units. */
const reconGroups = (stu: string, loss: string): ReconGroup[] => [
  { head: 'Consumption', cols: [{ key: 'consumption', head: 'Total consumption', sub: 'kVAh' }] },
  { head: 'IEX', cols: [
    { key: 'iexB', head: 'Purchased units (B)', sub: 'kWh' },
    { key: 'iexCtu', head: 'CTU loss', sub: 'kWh, variable' },
    { key: 'iexStu', head: 'STU loss', sub: `kWh, ${stu}` },
    { key: 'iexWheel', head: 'Wheeling loss', sub: `kWh, ${loss}` },
    { key: 'iexNet', head: 'Net units after losses', sub: 'kWh' },
  ] },
  { head: 'Open Access Solar', cols: [
    { key: 'solarC', head: 'Generated units (C)', sub: 'kWh' },
    { key: 'solarStu', head: 'STU loss', sub: `kWh, ${stu}` },
    { key: 'solarWheel', head: 'Wheeling loss', sub: `kWh, ${loss}` },
    { key: 'solarNet', head: 'Net units after losses', sub: 'kWh' },
  ] },
];

/** A column's total: the slots added up, null unless every slot has the figure. */
function reconTotal(rows: Recon[], key: ReconKey): { value: number | null; line: CalcLine | undefined } {
  const vals = rows.map((r) => shown(r[key]));
  const nums = vals.filter((v): v is number => v != null);
  return { value: vals.length && nums.length === vals.length ? nums.reduce((x, y) => x + y, 0) : null, line: rows[0]?.[key] };
}

/** the hover on a total: the column's figures added up */
const reconTip = (head: string, rows: Recon[], key: ReconKey, labels: string[]) => {
  const unit = rows[0]?.[key].unit;
  const w = unit && sumWorking(`${head} = the slots added up`, rows.map((r, i) => [labels[i]!, shown(r[key])]), unit === 'rs' ? 'rs' : unit === 'kvah' ? 'kvah' : 'kwh');
  return w ? JSON.stringify({ title: `${head}, total`, w } satisfies CalcHoverData) : undefined;
};

/** The bill-details rows: the charges with FPPA straight after fixed charges, then arrears and the totals. A charge
 *  that is nil on the bill (late payment surcharge, excess demand …) is left out, unless the app's figure differs. */
function detailRows(c: ReturnType<typeof calculateBill>): CalcLine[] {
  const rows = c.charges.flatMap((l) => (l.key === 'fixed' ? [l, ...c.adjustments] : [l]));
  return [...rows, ...c.arrears, ...c.details].filter((l) => l.status === 'mismatch' || (shown(l) ?? 0) !== 0);
}

/**
 * The open access table: the reconciliation (consumption, IEX, solar, each loss, the net units), then the total loss,
 * the units available, the billable consumption, the grid tariff and the amount, by ToD slot with a total row.
 * `totals`: the tail columns' totals (the bill's own totals for one plant, the plants added up for "All plants").
 */
export function OaTable({ slots, rows, totals, stuLabel, lossLabel }: {
  slots: CalcSlot[]; rows: Recon[]; totals: Partial<Totals>; stuLabel: string; lossLabel: string;
}) {
  const groups = reconGroups(stuLabel, lossLabel);
  const cols = groups.flatMap((g) => g.cols);
  // the first column of each group after Consumption: the split line runs before it, IEX from consumption, solar from IEX
  const splitKeys = new Set(groups.slice(1).map((g) => g.cols[0]!.key));
  const labels = slots.map((sl) => sl.label);
  const tail = tailColumns;
  return (
    <div className="ecv-table-wrap">
      <table className="ecv-table ecv-table--compact ecv-calc__table ecv-calc__table--wide ecv-calc__sheet">
        <thead>
          <tr>
            <th className="ecv-calc__stick" rowSpan={2}>TOD</th>
            {groups.map((g, gi) => <th key={g.head} colSpan={g.cols.length} className={gi > 0 ? 'ecv-calc__split' : undefined}>{g.head}</th>)}
            {tail.map((col, ti) => <th key={col.head + col.sub} className={ti === 0 ? 'num ecv-calc__split' : 'num'} rowSpan={2}>{col.head}<small className="ecv-sub">{col.sub}</small></th>)}
            <th className="num" rowSpan={2}>Grid tariff<small className="ecv-sub">₹/kVAh</small></th>
            <th className="num" rowSpan={2}>Amount<small className="ecv-sub">₹, billable × tariff</small></th>
          </tr>
          <tr>
            {cols.map((col) => <th key={col.key} className={splitKeys.has(col.key) ? 'num ecv-calc__split' : 'num'}>{col.head}<small className="ecv-sub">{col.sub}</small></th>)}
          </tr>
        </thead>
        <tbody>
          {slots.map((sl, i) => (
            <tr key={sl.tod}><td className="nowrap ecv-calc__stick">{sl.label}</td>
              {cols.map((col) => <td key={col.key} className={splitKeys.has(col.key) ? 'num ecv-calc__split' : 'num'}><Fig l={rows[i]![col.key]} /></td>)}
              {tail.map((col, ti) => <td key={col.head + col.sub} className={ti === 0 ? 'num ecv-calc__split' : 'num'}><Fig l={col.get(sl)} calcLabel={col.calcLabel} also={col.also?.(sl)} />{col.total === 'billableKvah' ? <Adjusted s={sl} /> : null}</td>)}
              <td className="num"><Fig l={sl.rate} />{sl.slabPct.printed != null || sl.slabPct.calc != null
                ? <small className="ecv-sub">{fmt(sl.slabPct, (sl.slabPct.printed ?? sl.slabPct.calc)!)} ToD</small> : null}</td>
              <td className="num"><Fig l={sl.amount} /></td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr><td className="ecv-calc__stick">Total</td>
            {cols.map((col) => {
              const t = reconTotal(rows, col.key);
              return <td key={col.key} className={splitKeys.has(col.key) ? 'num ecv-calc__split' : 'num'} data-calc={reconTip(col.head, rows, col.key, labels)}>
                {t.value != null && t.line ? fmt(t.line, t.value) : '—'}
              </td>;
            })}
            {tail.map((col, ti) => { const v = totals[col.total]; return <td key={col.head + col.sub} className={ti === 0 ? 'num ecv-calc__split' : 'num'} data-calc={colTip(col.head, slots, col.get)}>{v != null ? inr(v, col.dp ?? 3) : '—'}</td>; })}
            <td />
            <td className="num" data-calc={colTip('Amount', slots, (sl) => sl.amount)}>{totals.amountRs != null ? inr(totals.amountRs, 2) : '—'}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

/** "All plants": each plant's bill worked out as for one plant, then the same slots added up across the plants. */
export interface ConsolidatedOa { slots: CalcSlot[]; rows: Recon[]; totals: Partial<Totals>; stuLabel: string; lossLabel: string; plants: number }
export function consolidatedOa(bills: DiscomBill[]): ConsolidatedOa | null {
  const per = bills.flatMap((bill) => {
    const r = bill.reading;
    if (r.kind !== 'oa_adjustment' || !bill.tod.length) return [];
    const est = bill.basis === 'estimate';
    const c = calculateBill(r, bill.tod, { estimated: est, oa: bill.savings ? oaFromSavings(bill.savings) : [] });
    const stuLabel = pctLabel(bill.savings?.stu ?? STU_LOSS);
    const lossLabel = c.lineLossPct != null ? `${+c.lineLossPct.toFixed(2)}%` : 'line loss %';
    // c.slots follow the bill's ToD rows in number order, so the rows are taken the same way for the keys
    const tods = sortTod(bill.tod);
    return [{ c, stuLabel, lossLabel, rows: c.slots.map((sl) => reconcile(sl, bill, c.lineLossPct, stuLabel, lossLabel)), keys: slotKeys(tods), tods }];
  });
  if (!per.length) return null;
  // the same ToD slot across the plants: matched by hours (a plant may number its windows differently), not by number
  const bySlot = new Map<string, { tod: number; hours: string | null; slots: CalcSlot[]; rows: Recon[] }>();
  for (const p of per) p.c.slots.forEach((sl, i) => {
    const key = p.keys[i]!;
    const row = p.tods[i]!;
    const g = bySlot.get(key) ?? { tod: row.tod, hours: row.hours, slots: [], rows: [] };
    g.tod = Math.min(g.tod, row.tod);
    g.hours = g.hours ?? row.hours;
    g.slots.push(sl);
    g.rows.push(p.rows[i]!);
    bySlot.set(key, g);
  });
  const groups = [...bySlot.values()].sort((a, b) => a.tod - b.tod);
  const slots = groups.map((g) => ({ ...sumSlot(g.slots), label: `TOD-${g.tod}${g.hours ? ` (${g.hours})` : ''}` }));
  const rows = groups.map((g) => sumRecord(g.rows));
  const sumOf = (f: (s: CalcSlot) => number | null): number | null => {
    const vs = slots.map(f);
    return vs.length && vs.every((v): v is number => v != null) ? vs.reduce((a, v) => a + v, 0) : null;
  };
  const totals: Partial<Totals> = {
    totalLossKwh: sumOf((s) => shown(s.totalLossKwh)),
    availableKwh: sumOf((s) => shown(s.availableKwh)),
    availableKvah: sumOf((s) => shown(s.availableKvah)),
    billableKvah: sumOf((s) => shown(s.billableKvah)),
    amountRs: sumOf((s) => shown(s.amount)),
  };
  const one = (xs: string[]) => { const u = [...new Set(xs)]; return u.length === 1 ? u[0]! : 'varies'; };
  return {
    slots, rows, totals, plants: per.length,
    stuLabel: one(per.map((p) => p.stuLabel)),
    lossLabel: one(per.map((p) => p.lossLabel)),
  };
}

export function CalculatedBill({ bill }: { bill: DiscomBill }) {
  const r = bill.reading;
  if (r.kind !== 'oa_adjustment' || !bill.tod.length) return null;
  const est = bill.basis === 'estimate';
  const c = calculateBill(r, bill.tod, { estimated: est, oa: bill.savings ? oaFromSavings(bill.savings) : [] });
  const oa = r.oa_month ? monthLabel(r.oa_month) : 'the OA month';
  const cons = monthLabel(r.consumption_month);
  const stuLabel = pctLabel(bill.savings?.stu ?? STU_LOSS);
  const lossLabel = c.lineLossPct != null ? `${+c.lineLossPct.toFixed(2)}%` : 'line loss %';
  const rows = c.slots.map((sl) => reconcile(sl, bill, c.lineLossPct, stuLabel, lossLabel));
  const sub = est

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
        <OaTable slots={c.slots} rows={rows} totals={c.totals} stuLabel={stuLabel} lossLabel={lossLabel} />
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

      </div></CalcHover>
    </Card>
  );
}
