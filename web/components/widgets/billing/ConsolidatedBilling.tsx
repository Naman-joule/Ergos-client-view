// "All plants" on the savings and bill page: the client's plants added together for one bill month. Figures only: no bill
// documents, no per-plant bill comparison. Plants with no data for the month are named, not counted as zero.
// Layout: the realised savings in the folder with four tiles beside it, each plant's figures, then the open access table.

import type { CSSProperties } from 'react';
import type { Consolidated, PlantFigures } from '@/lib/consolidated-billing';
import { compact, inr, rupeeParts, rupees } from '@/lib/format';
import { shortNames } from '@/lib/plant-names';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { Folder, Sheet } from '@/components/ui/Folder';
import { Icon } from '@/components/ui/Icon';
import { Track } from '@/components/ui/Track';
import { Notice } from '@/components/ui/Empty';
import { OaTable, type ConsolidatedOa } from './CalculatedBill';
import { PlantAccordionRows } from './PlantAccordionRows';

const list = (names: string[]) => names.join(', ');
const pct = (part: number, whole: number) => `${((part / whole) * 100).toFixed(1)}%`;
const perKwh = (rs: number, kwh: number) => (kwh > 0 ? `₹${(rs / kwh).toFixed(2)} / kWh` : '—');
const rsL = (n: number) => `₹${compact(n)}`;
const orDash = (n: number | null, f: (n: number) => string) => (n == null ? '—' : f(n));

/** The open access a plant took this month, from what it paid: solar, IEX or both. */
function sources(p: PlantFigures): ('solar' | 'iex')[] {
  return [...((p.solarCostRs ?? 0) > 0 ? ['solar' as const] : []), ...((p.iexTotalRs ?? 0) > 0 ? ['iex' as const] : [])];
}

export function ConsolidatedBilling({ data, oa, oaByPlant, plantHref, plantCount, bill, tradeMonth }: {
  data: Consolidated;
  /** the open access table, the plants added up by ToD slot (null when no plant has an OA bill) */
  oa: ConsolidatedOa | null;
  /** each plant's own open access table (null without a bill or estimate), shown when its row is opened */
  oaByPlant: Record<number, ConsolidatedOa | null>;
  /** each plant's own Savings & bill page for the same bill */
  plantHref: Record<number, string>;
  plantCount: number;
  /** 'Oct 2026' style labels */
  bill: string; tradeMonth: string;
}) {
  const s = data.savings;
  const procurement = s.iexTotalRs + s.solarCostRs;
  const billed = data.bill.netPayableRs;
  const consumption = data.tod.reduce((a, t) => a + t.consumptionKvah, 0);
  const billable = data.tod.reduce((a, t) => a + t.billableKvah, 0);
  const energyRs = data.tod.reduce((a, t) => a + t.amountRs, 0);
  const oaKwh = s.solarKwh + s.iexSettledKwh;
  const savingsOk = s.included.length > 0 && s.savingsRs != null;
  const grid = s.finalGridCostRs;
  const { whole, paise } = rupeeParts(s.savingsRs ?? 0);
  const short = shortNames(data.plants.map((p) => p.plantName));
  const nameOf = new Map(data.plants.map((p, i) => [p.plantId, short[i] ?? p.plantName]));
  const topSavings = Math.max(0, ...data.plants.map((p) => p.savingsRs ?? 0));
  const hasBills = data.bill.included.length > 0;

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
        <div className="ecv-all-hero">
          <Folder sheets={savingsOk ? <>
            <Sheet kicker="Solar">Landed<b>{perKwh(s.solarCostRs, s.solarKwh)}</b><div className="ecv-all-sheet__gap">Units</div><b>{inr(s.solarKwh, 0)} kWh</b></Sheet>
            <Sheet kicker="IEX">Landed, incl. CSS<b>{perKwh(s.iexTotalRs, s.iexSettledKwh)}</b><div className="ecv-all-sheet__gap">Units</div><b>{inr(s.iexSettledKwh, 0)} kWh</b></Sheet>
            <Sheet kicker="Grid">Avoided<b>{grid != null ? perKwh(grid, oaKwh) : '—'}</b><div className="ecv-all-sheet__gap">Basis</div><b>Bill ToD tariff</b></Sheet>
          </> : undefined}>
            <div className="eg-folder__head">
              <h2 className="eg-folder__title">Savings</h2>
              <p className="eg-folder__sub"><span className="ecv-nowrap">{plantCount} plant{plantCount === 1 ? '' : 's'} · {bill} bill</span></p>
            </div>
            <div className="ecv-settle-hero">
              <div className="ecv-settle-hero__row">
                <div>
                  <div className="eg-overline ecv-on-folder-muted">Net savings, realised</div>
                  {savingsOk ? <div className="ecv-big ecv-big--money ecv-all-big">{whole}<span>{paise}</span></div> : <div className="ecv-big">—</div>}
                </div>
                {savingsOk && grid
                  ? <Chip lg tone={s.savingsRs! < 0 ? 'warning' : 'default'}><Icon name="arrow-up" size={14} />{pct(Math.abs(s.savingsRs!), grid)} {s.savingsRs! >= 0 ? 'below' : 'above'} the grid cost</Chip>
                  : null}
              </div>
              {!savingsOk ? <p className="ecv-on-folder-muted">No plant has realised savings for {tradeMonth} yet.</p> : null}
            </div>
            {savingsOk && grid
              ? <Track value={procurement / grid}
                left={`Open access cost ${rsL(procurement)}`} leftNote={`Solar ${rsL(s.solarCostRs)} · IEX ${rsL(s.iexTotalRs)} incl. CSS`}
                right={`Grid would have cost ${rsL(grid)}`} rightNote={`Same ${inr(oaKwh, 0)} kWh at the bill tariff`} />
              : null}
          </Folder>

          <div className="ecv-all-tiles"><div className="ecv-all-tiles__grid">
            <div className="eg-stat" data-series="demand">
              <div className="eg-stat__top"><span className="eg-stat__label">Consumption</span></div>
              <div className="eg-stat__date">{bill} · {data.bill.included.length || plantCount} plants</div>
              <div className="eg-stat__value">{hasBills ? inr(consumption, 0) : '—'}<span className="eg-stat__unit">kVAh</span></div>
              <div className="eg-stat__foot"><span>Sum of the bills</span></div>
            </div>
            <div className="eg-stat" data-series="solar">
              <div className="eg-stat__top"><span className="eg-stat__label">Open access</span></div>
              <div className="eg-stat__date">Net at the meter</div>
              <div className="eg-stat__value">{savingsOk ? inr(oaKwh, 0) : '—'}<span className="eg-stat__unit">kWh</span></div>
              <div className="eg-stat__foot"><span>{savingsOk ? `Solar ${compact(s.solarKwh)} · IEX ${compact(s.iexSettledKwh)}` : `UPSLDC accounts for ${tradeMonth}`}</span></div>
            </div>
            <div className="eg-stat" data-series="grid">
              <div className="eg-stat__top"><span className="eg-stat__label">Billable from the grid</span></div>
              <div className="eg-stat__date">After open access</div>
              <div className="eg-stat__value">{hasBills ? inr(billable, 0) : '—'}<span className="eg-stat__unit">kVAh</span></div>
              <div className="eg-stat__foot"><span>{hasBills && consumption > 0 ? `${pct(billable, consumption)} of consumption` : 'From the bills'}</span></div>
            </div>
            <div className="eg-stat" data-series="gov">
              <div className="eg-stat__top"><span className="eg-stat__label">Net payable</span></div>
              <div className="eg-stat__date">DISCOM bills</div>
              <div className="eg-stat__value">{billed != null ? rupees(billed, 0) : '—'}</div>
              <div className="eg-stat__foot"><span>{hasBills ? `ToD energy charge ${rsL(energyRs)}` : 'No bills yet'}</span></div>
            </div>
          </div></div>
        </div>

        <Card title="Savings by plant" sub="Most savings first · rate: the share of the grid cost each plant kept · click a plant for its ToD slots">
          <div className="ecv-table-wrap">
            <table className="ecv-table ecv-all-plants">
              <thead>
                <tr>
                  <th scope="col">Plant</th>
                  <th scope="col">Open access</th>
                  <th scope="col">Savings <small className="ecv-sub">₹</small></th>
                  <th scope="col" className="num">Rate</th>
                  <th scope="col" className="num">Grid without OA <small className="ecv-sub">₹</small></th>
                  <th scope="col" className="num">OA cost <small className="ecv-sub">₹, solar + IEX incl. CSS</small></th>
                  <th scope="col" className="num">Consumption <small className="ecv-sub">kVAh</small></th>
                  <th scope="col" className="num">Billable <small className="ecv-sub">kVAh</small></th>
                  <th scope="col" className="num">Net payable <small className="ecv-sub">₹</small></th>
                </tr>
              </thead>
              <PlantAccordionRows cols={9} rows={data.plants.map((p) => {
                const oaCost = p.solarCostRs == null && p.iexTotalRs == null ? null : (p.solarCostRs ?? 0) + (p.iexTotalRs ?? 0);
                const src = sources(p);
                const name = nameOf.get(p.plantId) ?? p.plantName;
                const own = oaByPlant[p.plantId] ?? null;
                return {
                  key: p.plantId, label: name, title: p.plantName,
                  cells: <>
                    <td>{src.length
                      ? <Chip>{src.map((k) => <span key={k} className={`ecv-all-dot ecv-all-dot--${k}`} />)}{src.map((k) => (k === 'solar' ? 'Solar' : 'IEX')).join(' + ')}</Chip>
                      : <span className="ecv-muted">—</span>}</td>
                    <td>
                      {p.savingsRs == null ? <span className="ecv-muted">No savings yet</span> : (
                        <span className="ecv-all-bar">
                          <span className="ecv-all-bar__value">{inr(p.savingsRs, 0)}</span>
                          <span className="ecv-all-bar__rail"><span style={{ '--w': `${topSavings > 0 ? Math.max(0, (p.savingsRs / topSavings) * 100) : 0}%` } as CSSProperties} /></span>
                        </span>
                      )}
                    </td>
                    <td className="num">{p.savingsRs != null && p.finalGridCostRs ? pct(p.savingsRs, p.finalGridCostRs) : '—'}</td>
                    <td className="num">{orDash(p.finalGridCostRs, (n) => inr(n, 0))}</td>
                    <td className="num">{orDash(oaCost, (n) => inr(n, 0))}</td>
                    <td className="num">{orDash(p.consumptionKvah, (n) => inr(n, 0))}</td>
                    <td className="num">{orDash(p.billableKvah, (n) => inr(n, 0))}</td>
                    <td className="num">{orDash(p.netPayableRs, (n) => inr(n, 0))}</td>
                  </>,
                  detail: <>
                    <div className="ecv-all-detail__head">
                      <h4>Open access savings, {name} by ToD slot</h4>
                      {plantHref[p.plantId]
                        ? <a className="eg-btn eg-btn--sm" href={plantHref[p.plantId]}>Open {name}’s Savings &amp; bill<Icon name="arrow-right" size={14} /></a> : null}
                    </div>
                    {own
                      ? <OaTable slots={own.slots} rows={own.rows} totals={own.totals} stuLabel={own.stuLabel} lossLabel={own.lossLabel} />
                      : <p className="ecv-muted">No DISCOM bill or estimate for {bill} yet, so there is no open access table for {name}.</p>}
                  </>,
                };
              })} />
              <tfoot>
                <tr>
                  <th scope="row">All {plantCount}</th>
                  <td />
                  <td className="ecv-all-total">{savingsOk ? inr(s.savingsRs!, 0) : '—'}</td>
                  <td className="num">{savingsOk && grid ? pct(s.savingsRs!, grid) : '—'}</td>
                  <td className="num">{grid != null ? inr(grid, 0) : '—'}</td>
                  <td className="num">{savingsOk ? inr(procurement, 0) : '—'}</td>
                  <td className="num">{hasBills ? inr(consumption, 0) : '—'}</td>
                  <td className="num">{hasBills ? inr(billable, 0) : '—'}</td>
                  <td className="num">{billed != null ? inr(billed, 0) : '—'}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </Card>

        <Card title="Open access savings, all plants by ToD slot" sub={oa ? `${oa.plants} plant${oa.plants === 1 ? '' : 's'} added up` : 'No plant has a DISCOM bill or estimate for this month'}>
          {oa ? (
            <OaTable slots={oa.slots} rows={oa.rows} totals={oa.totals} stuLabel={oa.stuLabel} lossLabel={oa.lossLabel} />
          ) : (
            <Notice>Nothing to show: the open access figures need a bill or estimate for {bill}.</Notice>
          )}
        </Card>

        <p className="ecv-footnote ecv-muted">
          Savings are realised from the UPSLDC energy accounts for {tradeMonth}. Consumption, billable units and net payable come from the {bill} bills.
        </p>
      </div>
    </>
  );
}
