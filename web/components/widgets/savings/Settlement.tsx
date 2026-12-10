import type { ReactNode } from 'react';
import type { EnergyAccountRow } from '@/lib/queries/upsldc';
import type { RealisedInputs } from '@/lib/queries/realised';
import { inr, rupeeParts, rupees } from '@/lib/format';
import { monthLabel } from '@/lib/bill-month';
import {
  DUTY, POWER_FACTOR, SOLAR_RATE, STU_LOSS, WHEELING_LOSS, keepFactor, pctLabel, periodBlocks, periodLabel,
  realisedSavings, settle, type SavingsPeriodIn,
} from '@/lib/settled';
import { formatRange } from '@/lib/time';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { Folder, Sheet } from '../../ui/Folder';
import { Icon } from '../../ui/Icon';
import { Track } from '../../ui/Track';

const mwh = (v: number | null) => (v == null ? '—' : inr(v, 3));
const kwh = (v: number | null) => (v == null ? '—' : inr(Math.round(v)));
const rs = (v: number | null) => (v == null ? '—' : rupees(v));
const rate = (v: number | null) => (v == null ? '—' : `₹${v.toFixed(4).replace(/0{1,2}$/, '')}`);
const n = (v: number | null) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const sum = (rows: EnergyAccountRow[], k: keyof EnergyAccountRow) => rows.reduce((a, r) => a + n(r[k] as number | null), 0);

const STU = pctLabel(STU_LOSS);
const WHEEL = pctLabel(WHEELING_LOSS);
const K_STU = keepFactor(STU_LOSS);
const K_WHEEL = keepFactor(WHEELING_LOSS);
const ED = pctLabel(DUTY);

type Place = 'down' | 'down-left' | 'side' | 'side-up';

/**
 * An ⓘ button whose formula shows on hover or keyboard focus (CSS only, so it works without JS).
 * `place`: down opens below and right-aligned, down-left below and left-aligned, side to the left (table cells,
 * which sit in a scrolling box), side-up to the left and growing upward (the table's last row).
 */
function Info({ label, place = 'down', tone, children }: { label: string; place?: Place; tone?: 'accent' | 'folder'; children: ReactNode }) {
  return (
    <span className={'ecv-info' + (tone ? ` ecv-info--${tone}` : '')}>
      <button type="button" className="ecv-info__btn" aria-label={label}>
        <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M12 11v7M12 6.5v.5" /></svg>
      </button>
      <span role="tooltip" className={`ecv-info__tip ecv-info__tip--${place}`}>{children}</span>
    </span>
  );
}

const Mono = ({ children }: { children: ReactNode }) => <span className="ecv-info__mono">{children}</span>;

/** The ToD energy rate and FPPCA % for a UPSLDC time period: the tariff's blocks in that period, averaged
 *  (A65's periods each sit inside one ToD slot, so this is that slot's rate). */
function periodTariff(timePeriod: string, inputs: RealisedInputs | null): { todRate: number | null; fppaPct: number; tods: string[] } {
  const blocks = new Set(periodBlocks(timePeriod));
  const rows = (inputs?.tariff ?? []).filter((t) => blocks.has(t.block) && t.baseRate != null);
  if (!rows.length) return { todRate: null, fppaPct: 0, tods: [] };
  const avg = (f: (t: (typeof rows)[number]) => number) => rows.reduce((a, t) => a + f(t), 0) / rows.length;
  const tods = [...new Set(rows.map((t) => (t.tod ?? '').replace(/_\d+$/, '').replace(/_/g, '-').toLowerCase()).filter(Boolean))];
  return { todRate: avg((t) => t.baseRate!), fppaPct: avg((t) => t.fppcaPct), tods };
}

/**
 * Realised savings for one bill, from UPSLDC's open-access energy account for its OA month:
 *   settled units            = C × (1 − STU loss) × (1 − wheeling loss)
 *   base grid ToD consumption = settled × 1000 / PF
 *   grid cost                = Σ(base × ToD rate)                          (the consumption month's tariff)
 *   ED cost = grid cost × 7.5% · FPPA cost = grid cost × FPPA · final grid cost = grid + ED + FPPA
 *   solar cost               = 4.2536 × B × (1 − STU) × (1 − wheeling)    (OA month)
 *   savings                  = final grid cost − solar cost − IEX cost      (IEX cost: the Billing page's, OA month)
 * Each figure's working shows on hover of its ⓘ.
 */
export function Settlement({ rows, bill, consumption, plantName, inputs }: {
  rows: EnergyAccountRow[]; bill: string; consumption: { from: string; to: string }; plantName: string;
  inputs: RealisedInputs | null;
}) {
  const version = rows.find((r) => r.report_version != null)?.report_version;
  const lines = rows.map((r) => ({ r, s: settle(n(r.total_share_mwh)) }));
  const inter = sum(rows, 'inter_state_schedule_mwh');
  const intra = sum(rows, 'intra_state_share_mwh');
  const t = settle(sum(rows, 'total_share_mwh'));
  const useMonth = monthLabel(consumption.from.slice(0, 7));
  const billMonth = monthLabel(bill);
  const useShort = useMonth.split(' ')[0];

  const tariffs = rows.map((r) => periodTariff(r.time_period, inputs));
  const periodsIn: SavingsPeriodIn[] = rows.map((r, i) => ({ label: r.time_period, total: n(r.total_share_mwh), todRate: tariffs[i]!.todRate, fppaPct: tariffs[i]!.fppaPct }));
  const iexCost = inputs?.billing.exchangeCostRs ?? 0;
  const sv = realisedSavings({ periods: periodsIn, intra, iexCostRs: iexCost });
  const fppaValues = [...new Set(tariffs.filter((x) => x.todRate != null).map((x) => +x.fppaPct.toFixed(2)))];
  const fppa = fppaValues.length === 1 ? `${fppaValues[0]}%` : fppaValues.length ? 'per ToD slot' : '—';
  const tariffMonth = inputs ? monthLabel(inputs.tariffMonth) : billMonth;
  const tariffFrom = inputs?.tariffFrom ? monthLabel(inputs.tariffFrom) : null;
  const fp = inputs?.fppa;
  const fppaFrom = fp?.from ? monthLabel(fp.from) : null;
  const fppaSource = !fp ? null
    : fp.source === 'override' ? `${fp.tariffName ? `${fp.tariffName} · ` : ''}${fppaFrom}’s FPPA, set by Joulewise (the tariff data has ${fp.tariffPct != null ? `${+fp.tariffPct.toFixed(2)}%` : 'none'})`
    : fp.source === 'plant' ? `${fp.tariffName ? `${fp.tariffName} · ` : ''}plant’s tariff for ${fppaFrom}`
    : fp.source === 'master' ? `${fp.tariffName ? `${fp.tariffName} · ` : ''}DISCOM master tariff for ${fppaFrom}`
    : fp.source === 'plant-earlier' ? `none published for ${tariffMonth}; carried from the plant’s ${fppaFrom} tariff data`
    : `none published for ${tariffMonth}, so 0%`;
  const slotsNote = inputs?.winterSlots ? 'winter ToD slots' : 'the tariff’s ToD slots';
  const tr = inputs?.trades;
  const b = inputs?.billing;
  const { whole, paise } = rupeeParts(sv.savingsRs ?? 0);
  // where the final grid cost went: solar, IEX and what was saved, as shares of it
  const paidRs = sv.solarCostRs + iexCost;
  const share = (x: number) => (sv.finalGridCostRs ? (x / sv.finalGridCostRs) * 100 : 0);
  const belowPct = sv.finalGridCostRs && sv.savingsRs != null ? share(sv.savingsRs) : null;
  const split = [
    { key: 'solar', label: 'Solar', pct: share(sv.solarCostRs) },
    { key: 'iex', label: 'IEX', pct: share(iexCost) },
  ];

  const settledFormula = <>
    <b>How settled units are worked out</b>
    <Mono>Settled = C × (1 − STU) × (1 − wheeling)<br />= C × (1 − {STU}) × (1 − {WHEEL})<br />= C × {K_STU} × {K_WHEEL}</Mono>
  </>;
  const savingsFormula = <Mono>Savings = Final grid cost − Solar cost − IEX cost<br />Final grid cost = Grid cost + ED cost + FPPA cost</Mono>;
  const savingsWorking = <Mono>= {rs(sv.finalGridCostRs)} − {rs(sv.solarCostRs)} − {rs(iexCost)}<br />= {rs(sv.savingsRs)}</Mono>;

  return (
    <>
      <div className="ecv-settle-row">
        <Folder sheets={<Sheet kicker="MWh settled"><b>{mwh(t.settled)}</b></Sheet>}>
          <div className="eg-folder__head">
            <h2 className="eg-folder__title ecv-settle-title">Realised savings
              <Info label="How the savings are worked out" place="down-left" tone="folder">
                <b>How the savings are worked out</b>
                {savingsFormula}
                {savingsWorking}
              </Info>
            </h2>
            <p className="eg-folder__sub"><span className="ecv-nowrap">{plantName} · {billMonth} bill</span></p>
          </div>
          <div className="ecv-settle-hero">
            <div className="ecv-settle-hero__row">
              <div>
                <div className="eg-overline ecv-on-folder-muted">Saved against the DISCOM bill</div>
                {sv.savingsRs == null
                  ? <div className="ecv-big">—</div>
                  : <div className="ecv-big ecv-big--money">{whole}<span>{paise}</span></div>}
              </div>
              {belowPct != null
                ? <Chip lg tone={belowPct < 0 ? 'warning' : 'default'}><Icon name="arrow-up" size={14} />{Math.abs(belowPct).toFixed(1)}% {belowPct >= 0 ? 'below' : 'above'} the final grid cost</Chip>
                : null}
            </div>
            <p className="ecv-on-folder-muted">
              {sv.savingsRs == null
                ? `No DISCOM ToD tariff for ${tariffMonth}, so the grid cost can’t be worked out.`
                : <>Final grid {rs(sv.finalGridCostRs)} − solar {rs(sv.solarCostRs)} − IEX {rs(iexCost)}</>}
            </p>
          </div>
          <div className="ecv-months">
            <div className="ecv-month">
              <span className="ecv-month__kicker">OA month</span>
              <b>{useMonth}</b>
              <span>{formatRange(consumption.from, consumption.to)} · power drawn</span>
            </div>
            <span className="ecv-months__arrow" aria-hidden="true"><Icon name="arrow-right" size={22} /></span>
            <div className="ecv-month">
              <span className="ecv-month__kicker">Consumption month</span>
              <b>{billMonth}</b>
              <span>DISCOM bill that settles {useShort}</span>
            </div>
          </div>
          {sv.finalGridCostRs
            ? <Track value={paidRs / sv.finalGridCostRs}
                left={`Paid ${rs(paidRs)}`} leftNote="Solar and IEX"
                right={`Final grid ${rs(sv.finalGridCostRs)}`} rightNote="What the DISCOM would have billed" />
            : null}
        </Folder>

        <div className="ecv-tiles ecv-tiles--stack">
          <div className="eg-stat" data-series="iex">
            <div className="eg-stat__top">
              <span className="eg-stat__label">Settled units
                <Info label="How settled units are worked out" place="down-left">
                  {settledFormula}
                  <Mono>= {mwh(t.total)} × {K_STU} × {K_WHEEL}<br />= {mwh(t.settled)} MWh</Mono>
                  <span className="ecv-info__note">C is UPSLDC’s total share of drawee (A + B) for {useMonth}.</span>
                </Info>
              </span>
              <span className="eg-stat__icon"><Icon name="bolt" size={16} /></span>
            </div>
            <div className="eg-stat__value">{mwh(t.settled)}<span className="eg-stat__unit">MWh</span></div>
            <div className="eg-stat__foot"><span>Of {mwh(t.total)} MWh total share (C)</span></div>
          </div>
          <div className="eg-stat" data-series="grid">
            <div className="eg-stat__top">
              <span className="eg-stat__label">STU loss · {STU}
                <Info label="How the STU loss is worked out" place="down-left">
                  <Mono>STU loss = C × {STU}<br />= {mwh(t.total)} × {STU_LOSS} = {mwh(t.stuLoss)} MWh<br />After STU = {mwh(t.total)} × {K_STU} = {mwh(t.afterStu)}</Mono>
                  <span className="ecv-info__note">{mwh(t.afterStu)} MWh is UPSLDC’s own “after accounting for losses” figure.</span>
                </Info>
              </span>
              <span className="eg-stat__icon"><Icon name="tower" size={16} /></span>
            </div>
            <div className="eg-stat__value">−{mwh(t.stuLoss)}<span className="eg-stat__unit">MWh</span></div>
            <div className="eg-stat__foot"><span>State transmission · leaves {mwh(t.afterStu)}</span></div>
          </div>
          <div className="eg-stat" data-series="gov">
            <div className="eg-stat__top">
              <span className="eg-stat__label">Wheeling loss · {WHEEL}
                <Info label="How the wheeling loss is worked out" place="down-left">
                  <Mono>Wheeling loss = after STU × {WHEEL}<br />= {mwh(t.afterStu)} × {WHEELING_LOSS} = {mwh(t.wheelingLoss)} MWh<br />Settled = {mwh(t.afterStu)} × {K_WHEEL} = {mwh(t.settled)}</Mono>
                </Info>
              </span>
              <span className="eg-stat__icon"><Icon name="grid" size={16} /></span>
            </div>
            <div className="eg-stat__value">−{mwh(t.wheelingLoss)}<span className="eg-stat__unit">MWh</span></div>
            <div className="eg-stat__foot"><span>DISCOM network · leaves {mwh(t.settled)}</span></div>
          </div>
        </div>
      </div>

      <Card title="How the savings add up"
        sub={`${plantName} · grid at ${tariffMonth}’s DISCOM ToD tariff (${slotsNote}) · solar and IEX for ${useMonth}`}
        actions={<Chip tone={fp && fp.source !== 'plant' && fp.source !== 'master' ? 'warning' : 'default'}>FPPA {fppa}</Chip>}
        className="ecv-sv-card">
        <div className="ecv-formula" aria-label="Formula used">
          <div className="ecv-formula__main">Savings = Final grid cost − Solar cost − IEX cost</div>
          <div className="ecv-formula__main ecv-formula__line">Final grid cost = Grid cost + ED cost + FPPA cost</div>
          <dl className="ecv-formula__defs">
            <div><dt>Base grid ToD consumption</dt><dd>Settled units × 1000 ÷ PF, PF = {POWER_FACTOR}</dd></div>
            <div><dt>Grid cost</dt><dd>Σ(Base grid ToD consumption × ToD rate)</dd></div>
            <div><dt>ED cost</dt><dd>Grid cost × ED charge, ED = {ED}</dd></div>
            <div><dt>FPPA cost</dt><dd>Grid cost × FPPA charge, FPPA = {fppa}</dd></div>
            <div><dt>FPPA used</dt><dd>{fppa}{fppaSource ? ` · ${fppaSource}` : ''}</dd></div>
            <div><dt>ToD rate</dt><dd>{tariffMonth} DISCOM tariff, on {slotsNote}</dd></div>
            <div><dt>Solar cost</dt><dd>₹{SOLAR_RATE} × [Intra-state (B) × (1 − {STU}) × (1 − {WHEEL})]</dd></div>
            <div><dt>IEX cost</dt><dd>IEX landed cost for {useMonth}, as on the Billing page</dd></div>
          </dl>
        </div>

        {sv.finalGridCostRs && sv.savingsRs != null ? (
          <div className="ecv-split">
            <div className="ecv-split__head"><span>Where the final grid cost went</span><span>{rs(sv.finalGridCostRs)} = 100%</span></div>
            <div className="ecv-split__bar" role="img"
              aria-label={`Final grid cost ${rs(sv.finalGridCostRs)}: ${split.map((x) => `${x.label} ${x.pct.toFixed(1)}%`).join(', ')}, ${sv.savingsRs >= 0 ? 'saved' : 'over'} ${Math.abs(belowPct!).toFixed(1)}%`}>
              {split.map((x) => x.pct > 0
                ? <span key={x.key} className={`ecv-split__seg ecv-split__seg--${x.key}`} style={{ flexBasis: `${Math.min(100, x.pct)}%` }}>{x.pct >= 8 ? `${x.label} ${x.pct.toFixed(1)}%` : null}</span>
                : null)}
              {sv.savingsRs > 0
                ? <span className="ecv-split__seg ecv-split__seg--saved">{belowPct! >= 8 ? `Saved ${belowPct!.toFixed(1)}%` : null}</span> : null}
            </div>
          </div>
        ) : null}

        <div className="ecv-sum" role="group" aria-label="Final grid cost breakdown">
          <div className="ecv-sum__item">
            <span className="ecv-sum__label">Grid cost
              <Info label="How the grid cost is worked out" place="down-left">
                <Mono>Grid cost = Σ(Base grid ToD consumption × ToD rate)<br />= {kwh(sv.baseKwh)} kWh across {sv.periods.length} ToD periods<br />= {rs(sv.gridCostRs)}</Mono>
                <span className="ecv-info__note">The DISCOM’s energy charge for the settled units, before duty and FPPA. Each period’s working is in the table below.</span>
              </Info></span>
            <b>{rs(sv.gridCostRs)}</b>
            <span className="ecv-sum__foot">{kwh(sv.baseKwh)} kWh at {tariffMonth}’s ToD rates</span>
          </div>
          <span className="ecv-sum__op" aria-hidden="true">+</span>
          <div className="ecv-sum__item">
            <span className="ecv-sum__label">ED cost
              <Info label="How the ED cost is worked out" place="down-left">
                <Mono>ED cost = Grid cost × ED charge<br />= {rs(sv.gridCostRs)} × {ED}<br />= {rs(sv.edCostRs)}</Mono>
              </Info></span>
            <b>{rs(sv.edCostRs)}</b>
            <span className="ecv-sum__foot">Electricity duty · {ED} of grid cost</span>
          </div>
          <span className="ecv-sum__op" aria-hidden="true">+</span>
          <div className="ecv-sum__item">
            <span className="ecv-sum__label">FPPA cost
              <Info label="How the FPPA cost is worked out" place="down-left">
                <Mono>FPPA cost = Grid cost × FPPA charge<br />= {rs(sv.gridCostRs)} × {fppa}<br />= {rs(sv.fppaCostRs)}</Mono>
                {fppaSource ? <span className="ecv-info__note">FPPA: {fppaSource}.</span> : null}
              </Info></span>
            <b>{rs(sv.fppaCostRs)}</b>
            <span className="ecv-sum__foot">FPPA {fppa} of grid cost</span>
          </div>
          <span className="ecv-sum__op" aria-hidden="true">=</span>
          <div className="ecv-sum__item ecv-sum__item--strong">
            <span className="ecv-sum__label">Final grid cost
              <Info label="How the final grid cost is worked out">
                <Mono>Final grid cost = Grid cost + ED cost + FPPA cost<br />= {rs(sv.gridCostRs)} + {rs(sv.edCostRs)} + {rs(sv.fppaCostRs)}<br />= {rs(sv.finalGridCostRs)}</Mono>
              </Info></span>
            <b>{rs(sv.finalGridCostRs)}</b>
            <span className="ecv-sum__foot">What the DISCOM would have billed</span>
          </div>
        </div>

        <div className="ecv-sum" role="group" aria-label="Savings breakdown">
          <div className="ecv-sum__item ecv-sum__item--strong">
            <span className="ecv-sum__label">Final grid cost</span>
            <b>{rs(sv.finalGridCostRs)}</b>
            <span className="ecv-sum__foot">Grid + ED + FPPA</span>
          </div>
          <span className="ecv-sum__op" aria-hidden="true">−</span>
          <div className="ecv-sum__item">
            <span className="ecv-sum__label"><span className="ecv-key ecv-key--solar" aria-hidden="true" />Solar cost
              <Info label="How the solar cost is worked out" place="down-left">
                <Mono>Solar kWh = B × {K_STU} × {K_WHEEL} × 1000<br />= {mwh(sv.intra)} × {K_STU} × {K_WHEEL} × 1000<br />= {kwh(sv.solarKwh)} kWh<br />Solar cost = {kwh(sv.solarKwh)} × ₹{SOLAR_RATE}<br />= {rs(sv.solarCostRs)}</Mono>
              </Info></span>
            <b>{rs(sv.solarCostRs)}</b>
            <span className="ecv-sum__foot">{kwh(sv.solarKwh)} kWh × ₹{SOLAR_RATE}</span>
          </div>
          <span className="ecv-sum__op" aria-hidden="true">−</span>
          <div className="ecv-sum__item">
            <span className="ecv-sum__label"><span className="ecv-key ecv-key--iex" aria-hidden="true" />IEX cost
              <Info label="Where the IEX cost comes from" place="down-left">
                <Mono>IEX cost = Σ landed cost of the month’s IEX buys<br />= {rs(iexCost)}{b?.exchangeRate != null ? <><br />= {kwh(b.exchangeKwh)} kWh × ₹{b.exchangeRate.toFixed(2)} landed</> : null}</Mono>
                <span className="ecv-info__note">The Billing page’s figure for {useMonth}: energy at the exchange price, transmission, scheduling, fees and cross-subsidy surcharge.</span>
              </Info></span>
            <b>{rs(iexCost)}</b>
            <span className="ecv-sum__foot">{b && b.exchangeKwh ? `${kwh(b.exchangeKwh)} kWh delivered` : `No IEX purchases in ${useMonth}`}</span>
          </div>
          <span className="ecv-sum__op" aria-hidden="true">=</span>
          <div className="ecv-sum__item ecv-sum__item--total">
            <span className="ecv-sum__label">Savings
              <Info label="How the savings are worked out" tone="accent">
                <b>Savings</b>
                {savingsFormula}
                {savingsWorking}
              </Info></span>
            <b>{rs(sv.savingsRs)}</b>
            <span className="ecv-sum__foot">{sv.finalGridCostRs && sv.savingsRs != null ? `${((sv.savingsRs / sv.finalGridCostRs) * 100).toFixed(1)}% below the final grid cost` : '—'}</span>
          </div>
        </div>
        {fp && (fp.source === 'plant-earlier' || fp.source === 'none')
          ? <p className="ecv-footnote ecv-muted">No FPPA is published for {tariffMonth} in the tariff data, so the grid uses {fppa}{fp.source === 'plant-earlier' ? `, carried from ${fppaFrom}’s tariff data` : ''}. The savings will change when {tariffMonth}’s FPPA is added.</p> : null}
        {tariffFrom ? <p className="ecv-footnote ecv-muted">{tariffMonth}’s DISCOM tariff isn’t in yet, so the grid is priced at {tariffFrom}’s.</p> : null}

        <h4 className="ecv-sv-sub">Grid cost by time of day</h4>
        <div className="ecv-table-wrap ecv-settle-table">
          <table className="ecv-table">
            <thead>
              <tr>
                <th>Time period</th>
                <th className="num">Settled units<small>MWh</small></th>
                <th className="num"><span className="ecv-th-info">Base grid ToD consumption
                  <Info label="How base grid ToD consumption is worked out">
                    <Mono>Base = settled units × 1000 ÷ PF<br />PF = {POWER_FACTOR}</Mono>
                  </Info></span><small>kWh</small></th>
                <th className="num">ToD rate<small>₹/kWh · {tariffFrom ?? tariffMonth}{inputs?.winterSlots ? ' · winter' : ''}</small></th>
                <th className="num">Grid cost<small>₹ · base × ToD rate</small></th>
                <th className="num">ED cost<small>₹ · {ED}</small></th>
                <th className="num"><span className="ecv-th-info">FPPA cost
                  {fppaSource ? <Info label="Where the FPPA comes from"><Mono>FPPA cost = Grid cost × {fppa}</Mono><span className="ecv-info__note">FPPA: {fppaSource}.</span></Info> : null}</span><small>₹ · {fppa}</small></th>
                <th className="num ecv-th-accent">Final grid cost<small>₹</small></th>
              </tr>
            </thead>
            <tbody>
              {sv.periods.map((p, i) => (
                <tr key={p.label}>
                  <td className="nowrap">{periodLabel(p.label)}{tariffs[i]!.tods.length ? <span className="ecv-muted ecv-tod"> · {tariffs[i]!.tods.join(', ')}</span> : null}</td>
                  <td className="num">{mwh(p.settled)}</td>
                  <td className="num">{kwh(p.baseKwh)}</td>
                  <td className="num">{rate(p.todRate)}</td>
                  <td className="num">{rs(p.gridCostRs)}</td>
                  <td className="num">{rs(p.edCostRs)}</td>
                  <td className="num">{rs(p.fppaCostRs)}</td>
                  <td className="num"><span className="ecv-td-info"><b>{rs(p.finalGridCostRs)}</b>
                    <Info label={`Final grid cost for ${periodLabel(p.label)}`} place="side">
                      <Mono>Base = {mwh(p.settled)} × 1000 ÷ {POWER_FACTOR} = {kwh(p.baseKwh)} kWh<br />Grid = {kwh(p.baseKwh)} × {rate(p.todRate)} = {rs(p.gridCostRs)}<br />ED = {rs(p.gridCostRs)} × {ED} = {rs(p.edCostRs)}<br />FPPA = {rs(p.gridCostRs)} × {fppa} = {rs(p.fppaCostRs)}<br />Final = {rs(p.gridCostRs)} + {rs(p.edCostRs)} + {rs(p.fppaCostRs)} = {rs(p.finalGridCostRs)}</Mono>
                    </Info></span></td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td>Total</td>
                <td className="num">{mwh(sv.settled)}</td>
                <td className="num">{kwh(sv.baseKwh)}</td>
                <td className="num">{sv.gridCostRs != null && sv.baseKwh ? rate(sv.gridCostRs / sv.baseKwh) : '—'}</td>
                <td className="num">{rs(sv.gridCostRs)}</td>
                <td className="num">{rs(sv.edCostRs)}</td>
                <td className="num">{rs(sv.fppaCostRs)}</td>
                <td className="num ecv-accent">{rs(sv.finalGridCostRs)}</td>
              </tr>
            </tfoot>
          </table>
        </div>

        <div className="ecv-sv-panels">
          <section className="ecv-sv-panel" aria-label={`IEX in ${useMonth}`}>
            <h4 className="ecv-sv-sub ecv-sv-sub--icon"><span className="ecv-sv-ico" data-series="iex"><Icon name="exchange" size={18} /></span>IEX · {useMonth}</h4>
            <dl className="ecv-sv-kv">
              <div><dt>Traded volume (cleared)</dt><dd>{tr && tr.clearedKwh ? `${kwh(tr.clearedKwh)} kWh` : '—'}</dd></div>
              <div><dt>Average price (MCP, volume weighted)</dt><dd>{tr?.avgMcp != null ? `₹${tr.avgMcp.toFixed(2)} / kWh` : '—'}</dd></div>
              <div><dt>Delivered to the plant</dt><dd>{b && b.exchangeKwh ? `${kwh(b.exchangeKwh)} kWh` : '—'}</dd></div>
              <div><dt>Landed rate</dt><dd>{b?.exchangeRate != null ? `₹${b.exchangeRate.toFixed(2)} / kWh` : '—'}</dd></div>
              <div><dt>IEX cost (Billing)</dt><dd>{rs(iexCost)}</dd></div>
              <div><dt>Trade days</dt><dd>{tr && tr.days ? `${tr.days} · ${formatRange(tr.from!, tr.to!)}` : '—'}</dd></div>
            </dl>
          </section>
          <section className="ecv-sv-panel" aria-label={`Solar in ${useMonth}`}>
            <h4 className="ecv-sv-sub ecv-sv-sub--icon"><span className="ecv-sv-ico" data-series="solar"><Icon name="solar" size={18} /></span>Solar · {useMonth}</h4>
            <dl className="ecv-sv-kv">
              <div><dt>Generation (meter)</dt><dd>{b && b.solarKwh ? `${kwh(b.solarKwh)} kWh` : '—'}</dd></div>
              <div><dt>Used by the plant</dt><dd>{b && b.solarKwh ? `${kwh(b.solarUsedKwh)} kWh` : '—'}</dd></div>
              <div><dt>Surplus</dt><dd>{b && b.solarKwh ? `${kwh(b.solarSurplusKwh)} kWh` : '—'}</dd></div>
              <div><dt>Solar units priced (B after losses)</dt><dd>{kwh(sv.solarKwh)} kWh</dd></div>
              <div><dt>Solar rate</dt><dd>₹{SOLAR_RATE} / kWh</dd></div>
              <div><dt>Solar cost</dt><dd>{rs(sv.solarCostRs)}</dd></div>
            </dl>
          </section>
        </div>
      </Card>

      <Card title="Settled units by time of day"
        sub={`${plantName} · OA month ${useMonth} · Consumption month ${billMonth}`}
        actions={<>
          <Chip tone="accent">Settled {mwh(t.settled)} MWh</Chip>
          {version != null ? <Chip>UPSLDC · Version {version}</Chip> : null}
        </>}>
        <div className="ecv-table-wrap ecv-settle-table">
          <table className="ecv-table">
            <thead>
              <tr>
                <th>Time period</th>
                <th className="num">Inter-state (A)<small>MWh</small></th>
                <th className="num">Intra-state (B)<small>MWh</small></th>
                <th className="num">Total share (C)<small>MWh</small></th>
                <th className="num"><span className="ecv-th-info">After STU loss · {STU}
                  <Info label="How the STU loss is worked out">
                    <Mono>After STU = C × (1 − {STU}) = C × {K_STU}</Mono>
                    <span className="ecv-info__note">UPSLDC prints this as the total share after accounting for losses.</span>
                  </Info></span><small>MWh</small></th>
                <th className="num"><span className="ecv-th-info">Wheeling loss · {WHEEL}
                  <Info label="How the wheeling loss is worked out">
                    <Mono>Wheeling loss = after STU × {WHEEL}</Mono>
                    <span className="ecv-info__note">Lost on the DISCOM network between the state grid and the meter.</span>
                  </Info></span><small>MWh lost</small></th>
                <th className="num ecv-th-accent"><span className="ecv-th-info">Settled units
                  <Info label="How settled units are worked out" tone="accent">{settledFormula}</Info></span><small>MWh</small></th>
              </tr>
            </thead>
            <tbody>
              {lines.map(({ r, s }) => (
                <tr key={r.time_period}>
                  <td className="nowrap">{periodLabel(r.time_period)}</td>
                  <td className="num">{mwh(r.inter_state_schedule_mwh)}</td>
                  <td className="num">{mwh(r.intra_state_share_mwh)}</td>
                  <td className="num">{mwh(r.total_share_mwh)}</td>
                  <td className="num">{mwh(r.total_share_after_losses_mwh)}</td>
                  <td className="num ecv-muted">−{mwh(s.wheelingLoss)}</td>
                  <td className="num"><span className="ecv-td-info"><b>{mwh(s.settled)}</b>
                    <Info label={`Working for ${periodLabel(r.time_period)}`} place="side">
                      <Mono>{mwh(s.total)} × {K_STU} = {mwh(s.afterStu)}<br />{mwh(s.afterStu)} × {K_WHEEL} = {mwh(s.settled)} MWh</Mono>
                    </Info></span></td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td>Total</td>
                <td className="num">{mwh(inter)}</td>
                <td className="num">{mwh(intra)}</td>
                <td className="num">{mwh(t.total)}</td>
                <td className="num">{mwh(sum(rows, 'total_share_after_losses_mwh'))}</td>
                <td className="num ecv-muted">−{mwh(t.wheelingLoss)}</td>
                <td className="num ecv-accent"><span className="ecv-td-info">{mwh(t.settled)}
                  <Info label="Working for the month" place="side-up" tone="accent">
                    <Mono>{mwh(t.total)} × {K_STU} = {mwh(t.afterStu)}<br />{mwh(t.afterStu)} × {K_WHEEL} = {mwh(t.settled)} MWh<br />= {inr(t.settled * 1000)} kWh settled</Mono>
                  </Info></span></td>
              </tr>
            </tfoot>
          </table>
        </div>
        <p className="ecv-footnote ecv-muted ecv-settle-note">From UPSLDC’s monthly open-access energy account for {useMonth} (ToD-wise transactions). Hover any ⓘ for the formula and the numbers behind it.</p>
      </Card>
    </>
  );
}
