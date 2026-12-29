// "All plants" on the savings and bill page: the client's plants added together for one bill month. Figures only: no bill
// documents, no per-plant bill comparison. Plants with no data for the month are named, not counted as zero.

import type { Consolidated } from '@/lib/consolidated-billing';
import { inr, rupees } from '@/lib/format';
import { Card } from '@/components/ui/Card';
import { Notice } from '@/components/ui/Empty';
import { OaTable, type ConsolidatedOa } from './CalculatedBill';

const list = (names: string[]) => names.join(', ');

export function ConsolidatedBilling({ data, oa, plantCount, bill, tradeMonth }: {
  data: Consolidated;
  /** the open access table, the plants added up by ToD slot (null when no plant has an OA bill) */
  oa: ConsolidatedOa | null;
  plantCount: number;
  /** 'Oct 2026' style labels */
  bill: string; tradeMonth: string;
}) {
  const s = data.savings;
  const procurement = s.iexTotalRs + s.solarCostRs;
  const billed = data.bill.netPayableRs;
  const consumption = data.tod.reduce((a, t) => a + t.consumptionKvah, 0);
  const billable = data.tod.reduce((a, t) => a + t.billableKvah, 0);
  const savingsOk = s.included.length > 0;

  return (
    <>
      {s.missing.length ? (
        <Notice>
          Savings are for {s.included.length} of {plantCount} plants. Not included, with no UPSLDC energy account or no tariff for {tradeMonth} yet: {list(s.missing)}.
        </Notice>
      ) : null}
      {data.bill.missing.length ? (
        <Notice>
          Bills are for {data.bill.included.length} of {plantCount} plants. No bill or estimate yet for {bill}: {list(data.bill.missing)}.
        </Notice>
      ) : null}
      {data.hoursDiffer ? (
        <Notice>The plants read some ToD slots with different hours. Their figures are added up by slot number; check the slot hours before relying on the split.</Notice>
      ) : null}

      <div className="ecv-sb-stack">
        <Card title={`All plants · ${bill} bill`} sub={`${plantCount} plant${plantCount === 1 ? '' : 's'} together`}>
          <dl className="ecv-calc__meta">
            <div><dt>Consumption</dt><dd>{inr(consumption, 3)} kVAh</dd></div>
            <div><dt>Billable from the grid</dt><dd>{inr(billable, 3)} kVAh</dd></div>
            <div><dt>Net payable (bills)</dt><dd>{billed != null ? rupees(billed, 2) : '—'}</dd></div>
            <div><dt>Procurement cost</dt><dd>{savingsOk ? rupees(procurement, 2) : '—'}</dd></div>
            <div><dt>Savings</dt><dd>{s.savingsRs != null ? rupees(s.savingsRs, 2) : '—'}</dd></div>
          </dl>
        </Card>

        <Card title="Open access savings, all plants by ToD slot" sub={oa ? `${oa.plants} plant${oa.plants === 1 ? '' : 's'} added up` : 'No plant has a DISCOM bill or estimate for this month'}>
          {oa ? (
            <OaTable slots={oa.slots} rows={oa.rows} totals={oa.totals} stuLabel={oa.stuLabel} lossLabel={oa.lossLabel} />
          ) : (
            <Notice>Nothing to show: the open access figures need a bill or estimate for {bill}.</Notice>
          )}
        </Card>

        <Card title="Procurement and savings" sub={`Realised · from the UPSLDC energy accounts for ${tradeMonth}`}>
          {savingsOk ? (
            <dl className="ecv-calc__meta">
              <div><dt>Grid cost without open access</dt><dd>{s.finalGridCostRs != null ? rupees(s.finalGridCostRs, 2) : '—'}</dd></div>
              <div><dt>IEX cost incl. CSS</dt><dd>{rupees(s.iexTotalRs, 2)}</dd></div>
              <div><dt>Solar cost</dt><dd>{rupees(s.solarCostRs, 2)}</dd></div>
              <div><dt>Solar units settled</dt><dd>{inr(s.solarKwh, 0)} kWh</dd></div>
              <div><dt>IEX units settled</dt><dd>{inr(s.iexSettledKwh, 0)} kWh</dd></div>
              <div><dt>Savings</dt><dd>{s.savingsRs != null ? rupees(s.savingsRs, 2) : '—'}</dd></div>
            </dl>
          ) : (
            <Notice>No plant has realised savings for {tradeMonth} yet.</Notice>
          )}
        </Card>
      </div>
    </>
  );
}
