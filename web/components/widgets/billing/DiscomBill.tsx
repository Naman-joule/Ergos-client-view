import type React from 'react';
import type { DiscomBill as DiscomBillData } from '@/lib/queries/bill-reading';
import { TOD_COLS, HEADER_FIELDS } from '@/lib/queries/bill-reading';
import type { BillCharges } from '@/lib/bill-savings';
import { inr, pct, rupees } from '@/lib/format';
import { formatDate } from '@/lib/time';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { Notice } from '@/components/ui/Empty';
import { StatTile } from '@/components/ui/StatTile';
import { Icon } from '@/components/ui/Icon';
import { Agree, SlotTable } from './SlotTable';
import { BillFigureValue } from './BillHighlight';
import { IexObligation } from './IexObligation';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLabel = (m: string) => `${MON[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const units = (v: number, dp = 0) => inr(v, dp);
const signed = (v: number, dp = 0) => (v > 0 ? '+' : '') + inr(v, dp);

const STATUS: Record<string, { tone: 'accent' | 'warning' | 'default'; label: string }> = {
  read: { tone: 'accent', label: 'Checks passed' },
  needs_review: { tone: 'warning', label: 'Needs review' },
  corrected: { tone: 'default', label: 'Corrected by Joulewise' },
};

/** `part` picks one card: the realised savings (tiles), the By ToD slot table, the reconciliation card, or both reconciliation and month-cost cards. */
export function DiscomBill({ bill, plantId, plantName, params, filesHref, isAdmin, saveAction, part }: {
  bill: DiscomBillData; plantId: number; plantName: string; params: Record<string, string | number>; filesHref: string; isAdmin: boolean; part: 'savings' | 'slots' | 'reconciliation' | 'detail';
  saveAction?: (form: FormData) => Promise<void>;
}) {
  const { reading: r, savings: s } = bill;
  const isEst = bill.basis === 'estimate';
  const failed = r.checks.filter((c) => !c.ok);
  const st = STATUS[r.status] ?? STATUS.read!;
  const oa = r.oa_month ? monthLabel(r.oa_month) : 'the month before';
  const picker = bill.months.length > 1 ? (
    <form method="get" action="/billing#discom-bill" className="eg-seg eg-seg--sm" role="group" aria-label="Consumption month">
      {Object.entries(params).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      {[...bill.months].slice(0, 8).reverse().map((m) => (
        <button key={m.month} type="submit" name="bill" value={m.month} aria-pressed={m.month === r.consumption_month}
          title={m.basis === 'estimate' ? 'Estimated — no DISCOM bill yet' : m.status === 'needs_review' ? 'Needs review' : undefined}>
          {monthLabel(m.month)}{m.basis === 'estimate' ? ' (est.)' : m.status === 'needs_review' ? ' ·!' : ''}
        </button>
      ))}
    </form>
  ) : undefined;
  const sub = isEst ? (
    <>
      {plantName} · {monthLabel(r.consumption_month)} consumption, open access bought in {oa}
      {' · '}<Chip tone="warning">Estimated · no bill yet</Chip>
      {bill.estimate ? (
        <>
          {' · '}{bill.estimate.meterDays} days metered{bill.estimate.projectedDays > 0 ? ', projected to full month' : ''}
        </>
      ) : null}
    </>
  ) : (
    <>
      {plantName} · {monthLabel(r.consumption_month)} consumption, open access bought in {oa}
      {r.bill_no ? <> · bill no. {r.bill_no}</> : null}{r.bill_date ? <>, dated {formatDate(r.bill_date)}</> : null}
      {' · '}<Chip tone={st.tone}>{st.label}</Chip> <a href={filesHref}>See the bill</a>
    </>
  );

  if (!s) {
    if (part !== 'savings') return null;
    return (
      <Card title="DISCOM bill" sub={sub} actions={picker}>
        <p className="eg-muted">{bill.noUpsldc
          ? <>No UPSLDC energy account is loaded for {oa}, so the open access units can’t be split into IEX and solar, and the savings can’t be worked out yet. They will show once it’s uploaded.</>
          : isEst && bill.estimate?.meterDays === 0
            ? <>No meter readings are loaded for {monthLabel(r.consumption_month)} yet, so the estimated bill and savings can’t be worked out.</>
            : <>This bill isn’t an open access adjustment bill, so there are no open access units to settle against it.</>}
          {r.net_payable_rs != null ? <> Net payable: <b>{rupees(r.net_payable_rs, 2)}</b>.</> : null}</p>
      </Card>
    );
  }

  const tot = (k: keyof (typeof s.slots)[number]) => s.slots.reduce((a, x) => a + (x[k] as number), 0);
  // The headline is the bill's net payable. It is the grid charges printed on the bill plus the arrears from earlier
  // months; IEX and solar are not on the DISCOM bill, so they are left out here. Any gap is shown, not hidden.
  const net = r.net_payable_rs ?? s.actual.totalRs;
  const arrear = r.arrear_rs ?? 0;
  const other = r.net_payable_rs != null ? r.net_payable_rs - s.actual.totalRs - arrear : 0;
  const split = isEst || r.net_payable_rs == null ? '' : ` · grid charges ${rupees(s.actual.totalRs)}${arrear ? ` + arrears ${rupees(arrear)}` : ''}${Math.abs(other) > 1 ? `${other > 0 ? ' + other ' : ' − other '}${rupees(Math.abs(other))}` : ''}`;
  if (part === 'savings') return (
      <Card title="Realised savings from the DISCOM bill" sub={sub} actions={picker}>
        {!isEst && failed.length ? (
          <Notice>Some figures read from this bill don’t add up, so check them against the bill before relying on these numbers:{' '}
            {failed.slice(0, 4).map((c) => `${c.name} (${c.detail})`).join('; ')}{failed.length > 4 ? `; and ${failed.length - 4} more` : ''}.</Notice>
        ) : null}
        {isEst && bill.estimate?.assumptions.tariffSource === 'missing' ? (
          <Notice>No DISCOM ToD tariff rows were found for {monthLabel(r.consumption_month)}; grid energy charges and savings could not be priced.</Notice>
        ) : null}
        <div className="ecv-tiles-wrap">
          <div className="ecv-tiles ecv-tiles--row" style={{ '--n': 4, '--n-md': 2 } as React.CSSProperties}>
            <StatTile series="grid" label={isEst ? 'Estimated DISCOM bill' : 'DISCOM bill'} icon="grid" date={monthLabel(r.consumption_month)}
              value={isEst ? rupees(s.actualTotalRs) : <BillFigureValue k="net_payable" text={rupees(net, 2)}>{rupees(net)}</BillFigureValue>} unit=""
              foot={isEst
                ? `Grid ${rupees(s.actual.totalRs)} (${units(tot('billGridKvah'))} kVAh) + IEX + Solar`
                : `${units(tot('billGridKvah'))} kVAh billed from the grid${split}`} />
            <StatTile series="iex" label="Power exchange" icon="exchange" date={oa} value={rupees(s.iex.totalRs)} unit=""
              foot={`incl. CSS ${rupees(s.iex.cssRs)} · ${units(s.iex.settledKwh)} kWh settled`} />
            <StatTile series="solar" label="Solar" icon="sun" date={oa} value={rupees(s.solar.costRs)} unit=""
              foot={`${units(s.solar.generationKwh)} kWh generated × ₹3.39 + wheeling and STU charges`} />
            <StatTile series="demand" label={isEst ? 'Estimated savings' : 'Realised savings'} icon="rupee" date={monthLabel(r.consumption_month)} value={rupees(s.savingsRs)} unit=""
              foot={<>{s.savingsPct != null ? `${pct(s.savingsPct, 1)} of the all-grid bill` : null} · {rupees(s.savingsAfterRebateRs)} after the due-date rebate</>} />
          </div>
        </div>
      </Card>
  );
  if (part === 'slots') return (
    <Card title="By ToD slot" sub={`${oa} open access, slot by slot${isEst ? ' (estimated)' : ''} · click a value to see how it’s worked out`}>
      <SlotTable slots={s.slots} estimated={isEst} />
      {isEst && bill.estimate ? (
        <p className="eg-card__sub ecv-footnote">
          Estimated from {bill.estimate.projectedDays > 0 ? `metered demand (${bill.estimate.meterDays} days projected to full month)` : `metered demand (${bill.estimate.meterDays} days)`} ÷ {s.pf} PF,{' '}
          {pct(s.lineLoss, 0)} line loss, {bill.estimate.assumptions.fppaPct}% FPPA, {bill.estimate.assumptions.edPct}% ED, and {rupees(bill.estimate.assumptions.fixedRs)} fixed charges.
          IEX and solar reaching the plant = UPSLDC’s share × (1 − {pct(s.stu)} STU) × (1 − {pct(s.lineLoss, 0)} line loss) ÷ {s.pf} PF.
        </p>
      ) : (
        <p className="eg-card__sub ecv-footnote">Each slot’s consumption is met by open access carried in from the month before, then IEX, then solar; the rest is billed from the grid.
          IEX and solar reaching the plant = UPSLDC’s share × (1 − {pct(s.stu)} STU) × (1 − {pct(s.lineLoss, 0)} line loss) ÷ {s.pf} PF.
          A slot’s savings = the grid units it avoided × its rate with FPPA and ED, less its share of the IEX and solar cost. Excess open access in one slot can’t be used in another.</p>
      )}
    </Card>
  );
  const recon = (
    <Card title="Reconciliation" sub={`Each step checked against the next, ${oa} open access · ✓ within 0.5%`}>
      <ol className="ecv-recon">
        <li>
          <b>IEX purchases → UPSLDC.</b> Each 15-minute block’s purchase, less that week’s CTU transmission loss (Grid-India), against UPSLDC’s inter-state schedule (A).
          <div className="ecv-table-wrap">
            <table className="ecv-table ecv-table--compact">
              <thead><tr><th>UPSLDC period</th><th className="num">Bought kWh</th><th className="num">After CTU loss</th><th className="num">UPSLDC A kWh</th><th className="num">Difference</th></tr></thead>
              <tbody>
                {s.periods.map((p) => (
                  <tr key={p.label}><td>{p.label}</td><td className="num">{units(p.tradeKwh)}</td><td className="num">{units(p.tradeAfterCtuKwh)}</td>
                    <td className="num">{units(p.upsldcIexKwh)}</td><td className="num">{signed(p.diffKwh)} <Agree ok={p.ok} ours={p.tradeAfterCtuKwh} theirs={p.upsldcIexKwh} unit="kWh" /></td></tr>
                ))}
              </tbody>
            </table>
          </div>
          <small className="eg-muted">
            {bill.obligation.uploadedDays} day{bill.obligation.uploadedDays === 1 ? '' : 's'} priced from uploaded obligation reports, {bill.obligation.reportDays - bill.obligation.uploadedDays} from ergOS’s statements
            {bill.obligation.missingDays ? `, ${bill.obligation.missingDays} from the trades (no report)` : ''}.
            {s.dayMismatches.length
              ? <> Trades and the obligation report’s traded volume differ, or there is no report, on {s.dayMismatches.slice(0, 8).map((d) => formatDate(d.date)).join(', ')}{s.dayMismatches.length > 8 ? ` and ${s.dayMismatches.length - 8} more days` : ''}.</>
              : s.days.length ? ' Every trading day matches its obligation report.' : null}
          </small>
        </li>
        <li>
          <b>UPSLDC → the bill.</b> UPSLDC’s total share (A + B) less {pct(s.stu)} STU loss, against the bill’s OA units at periphery: {s.checks.upsldcToBill
            ? <Chip tone="accent">✓ every slot</Chip>
            : <Chip tone="warning">differs in {s.slots.filter((x) => !x.peripheryOk).map((x) => `TOD-${x.tod}`).join(', ')}</Chip>} (the slot table above).
        </li>
        <li>
          <b>Settlement → the bill.</b> Consumption less the open access set off, against the bill’s billable units: {s.checks.gridToBill
            ? <Chip tone="accent">✓ every slot</Chip>
            : <Chip tone="warning">differs in {s.slots.filter((x) => !x.gridOk).map((x) => `TOD-${x.tod}`).join(', ')}</Chip>}.
        </li>
      </ol>
      {r.oa_month ? <IexObligation plantId={plantId} month={r.oa_month.slice(0, 7)} /> : null}
    </Card>
  );
  if (part === 'reconciliation') return recon;
  return (
    <>
      {recon}

      <Card title="What the month cost, against all from the grid" sub="The bill re-priced with every slot’s whole consumption billed at its rate, with the bill’s own FPPA, ED and rebate. Arrears and late payment surcharge are left out of both.">
        <div className="ecv-table-wrap">
          <table className="ecv-table">
            <thead><tr><th /><th className="num">Actual</th><th className="num">All from the grid</th><th className="num ecv-sticky-end">Difference</th></tr></thead>
            <tbody>
              <CostRow label="Energy charges" a={s.actual.energyRs} g={s.allGrid.energyRs} />
              <CostRow label="Fixed charges" a={s.actual.fixedRs} g={s.allGrid.fixedRs} />
              {s.actual.minimumRs || s.actual.excessDemandRs ? <CostRow label="Minimum and excess demand" a={s.actual.minimumRs + s.actual.excessDemandRs} g={s.allGrid.minimumRs + s.allGrid.excessDemandRs} /> : null}
              {s.actual.lowPfRs ? <CostRow label="Low power factor surcharge" a={s.actual.lowPfRs} g={s.allGrid.lowPfRs} /> : null}
              <CostRow label={`FPPA (${r.fppa_pct ?? 0}%)`} a={s.actual.fppaRs} g={s.allGrid.fppaRs} />
              <CostRow label={`Electricity duty (${r.ed_pct ?? 0}%)`} a={s.actual.edRs} g={s.allGrid.edRs} />
              <CostRow label="DISCOM bill" a={s.actual.totalRs} g={s.allGrid.totalRs} strong />
              <CostRow label="Power exchange (obligation reports + CSS)" a={s.iex.totalRs} g={0} />
              <CostRow label={`Solar generation (${units(s.solar.generationKwh)} kWh × ₹3.39)`} a={s.solar.generationRs} g={0} />
              <CostRow label="Solar STU transmission (₹0.3075/kWh on generation, 50% waived)" a={s.solar.stuRs} g={0} />
              <CostRow label={`Solar wheeling (₹0.9318/kWh on generation less ${(s.stu * 100).toFixed(2)}% STU loss, 50% waived)`} a={s.solar.wheelingRs} g={0} />
            </tbody>
            <tfoot>
              <CostRow label="Total" a={s.actualTotalRs} g={s.allGrid.totalRs} strong />
              <CostRow label={`After the ${r.rebate_pct ?? 0}% due-date rebate`} a={s.actualTotalAfterRebateRs} g={s.allGrid.totalAfterRebateRs} />
            </tfoot>
          </table>
        </div>
        <p className="eg-card__sub ecv-footnote">Difference = all from the grid − actual: the realised savings. Read from the DISCOM bill by Claude{r.model ? ` (${r.model})` : ''}{r.corrected_at ? ', then corrected by Joulewise' : ''}; the bill remains the official record.</p>
        {isAdmin && saveAction ? <EditReading bill={bill} action={saveAction} /> : null}
      </Card>
    </>
  );
}

function CostRow({ label, a, g, strong }: { label: string; a: number; g: number; strong?: boolean }) {
  const W = strong ? 'b' : 'span';
  return (
    <tr>
      <td>{strong ? <b>{label}</b> : label}</td>
      <td className="num"><W>{rupees(a)}</W></td>
      <td className="num"><W>{g ? rupees(g) : '—'}</W></td>
      <td className="num ecv-sticky-end"><W>{rupees(g - a)}</W></td>
    </tr>
  );
}

const TOD_LABEL: Record<string, string> = {
  hours: 'Hours', prev_kvah: 'OA month kVAh', consumption_kvah: 'Consumption kVAh', oa_periphery_kwh: 'OA at periphery kWh',
  available_kwh: 'Available kWh', available_kvah: 'Available kVAh', extra_prev_kvah: 'Carried in kVAh', adjusted_kvah: 'Adjusted kVAh',
  billable_kvah: 'Billable kVAh', slab_pct: 'ToD %', rate: 'Rate', amount_rs: 'Amount ₹',
};

/** Admin: correct the figures read from the bill. Saving marks the reading 'corrected'; the reader then leaves it. */
function EditReading({ bill, action }: { bill: DiscomBillData; action: (form: FormData) => Promise<void> }) {
  const r = bill.reading as unknown as Record<string, unknown>;
  return (
    <details className="ecv-howcalc ecv-edit">
      <summary><Icon name="sliders" size={14} /> Correct the figures read from this bill <span>Joulewise only</span></summary>
      <form action={action} className="ecv-edit__form">
        <input type="hidden" name="month" value={bill.reading.consumption_month} />
        <div className="ecv-edit__grid">
          {HEADER_FIELDS.map((f) => (
            <label key={f}><span>{f.replace(/_/g, ' ').replace(/ rs$/, ' ₹')}</span>
              <input name={`h.${f}`} type="number" step="any" defaultValue={r[f] == null ? '' : String(r[f])} /></label>
          ))}
        </div>
        <div className="ecv-table-wrap">
          <table className="ecv-table ecv-table--compact">
            <thead><tr><th>Slot</th>{TOD_COLS.map((c) => <th key={c}>{TOD_LABEL[c]}</th>)}</tr></thead>
            <tbody>
              {bill.tod.map((t) => (
                <tr key={t.tod}><td>TOD-{t.tod}</td>
                  {TOD_COLS.map((c) => (
                    <td key={c}><input name={`t.${t.tod}.${c}`} type={c === 'hours' ? 'text' : 'number'} step="any" size={9}
                      defaultValue={(t as unknown as Record<string, unknown>)[c] == null ? '' : String((t as unknown as Record<string, unknown>)[c])} /></td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <button type="submit" className="eg-btn eg-btn--sm eg-btn--primary">Save corrections</button>
      </form>
    </details>
  );
}
