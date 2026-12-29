import type { ReactNode } from 'react';
import type { EnergyAccountRow } from '@/lib/queries/upsldc';
import type { RealisedInputs } from '@/lib/queries/realised';
import { inr, rupeeParts, rupees } from '@/lib/format';
import { monthLabel } from '@/lib/bill-month';
import {
  CSS_RATE, DUTY, POWER_FACTOR, SOLAR_RATE, STU_LOSS, WHEELING_LOSS, keepFactor, pctLabel, periodBlocks, periodLabel,
  realisedSavings, settle, todName, type SavingsPeriodIn,
} from '@/lib/settled';
import { formatRange } from '@/lib/time';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { Folder, Sheet } from '../../ui/Folder';
import { Icon } from '../../ui/Icon';
import { Track } from '../../ui/Track';
import { InfoTip } from '../../ui/InfoTip';
import { MonthChain, billChainSteps } from './MonthChain';
import { periodTariff } from '@/lib/realised-bill';

const mwh = (v: number | null) => (v == null ? '—' : inr(v, 3));
const kwh = (v: number | null) => (v == null ? '—' : inr(Math.round(v)));
const kwh2 = (v: number | null) => (v == null ? '—' : inr(v, 2));
const rs = (v: number | null) => (v == null ? '—' : rupees(v));
const MON3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayMon = (d: string) => `${Number(d.slice(8, 10))} ${MON3[Number(d.slice(5, 7)) - 1]}`;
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
/** ⓘ with the working for a figure; `place` is kept for the call sites, the popover places itself on screen */
function Info({ label, tone, children }: { label: string; place?: Place; tone?: 'accent' | 'folder'; children: ReactNode }) {
  return <InfoTip label={label} tone={tone}>{children}</InfoTip>;
}

const Mono = ({ children }: { children: ReactNode }) => <span className="ecv-info__mono">{children}</span>;



interface CostRow { label: string; kwh: number | null; rs: number | null }

/**
 * A cost table: particulars against Units (kWh), Total value (₹) and Rate (₹/unit = value ÷ units), the same three
 * columns for IEX and for solar. The total row's rate is the average rate; volumes with no cost follow it, units only.
 */
function CostTable({ caption, rows, total, memo }: {
  caption: string; rows: CostRow[]; total: CostRow & { note: string }; memo: { label: string; kwh: number | null }[];
}) {
  const per = (r: CostRow) => (r.kwh && r.rs != null ? r.rs / r.kwh : null);
  // every rate to 4 decimals, so the column lines up
  const rate = (v: number | null) => (v == null ? '—' : `₹${v.toFixed(4)}`);
  return (
    <div className="ecv-table-wrap ecv-sv-cost">
      <table className="ecv-table">
        <caption className="ecv-sr">{caption}</caption>
        <thead>
          <tr><th>Particulars</th><th className="num">Units<small>kWh</small></th><th className="num">Total value<small>₹</small></th><th className="num">Rate<small>₹ / unit</small></th></tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label}><td>{r.label}</td><td className="num">{kwh2(r.kwh)}</td><td className="num">{rs(r.rs)}</td><td className="num">{rate(per(r))}</td></tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td><span className="ecv-td-info">{total.label}<Info label={total.label}><Mono>Rate = {rs(total.rs)} ÷ {kwh2(total.kwh)} kWh = {rate(per(total))} / kWh</Mono><span className="ecv-info__note">{total.note}.</span></Info></span></td>
            <td className="num">{kwh2(total.kwh)}</td><td className="num">{rs(total.rs)}</td><td className="num ecv-accent">{rate(per(total))}</td>
          </tr>
          {memo.map((m) => (
            <tr key={m.label} className="ecv-sv-cost__memo"><td>{m.label}</td><td className="num">{kwh2(m.kwh)}</td><td className="num">—</td><td className="num">—</td></tr>
          ))}
        </tfoot>
      </table>
    </div>
  );
}

/**
 * Realised savings for one bill, from UPSLDC's open-access energy account for its OA month:
 *   settled units            = C × (1 − STU loss) × (1 − wheeling loss)
 *   base grid ToD consumption = settled × 1000 / PF
 *   grid cost                = Σ(base × ToD rate)                          (the consumption month's tariff)
 *   FPPA cost = grid cost × FPPA · ED cost = (grid cost + FPPA cost) × 7.5% · final grid cost = grid + ED + FPPA
 *   solar cost               = 4.2536 × B × (1 − STU) × (1 − wheeling)    (OA month)
 *   savings                  = final grid cost − solar cost − IEX cost      (IEX cost: the OA month's obligation reports, day by day,
 *                              + CSS ₹0.49 × A × (1 − STU) × (1 − wheeling), UPSLDC's settled inter-state units)
 * Each figure's working shows on hover of its ⓘ.
 */
export function Settlement({ rows, bill, consumption, plantName, inputs, part = 'all', showChain = true, showDaily = true, showUnits = true, showBar = true, showFppa = true, showTodChips = true }: {
  rows: EnergyAccountRow[]; bill: string; consumption: { from: string; to: string }; plantName: string;
  inputs: RealisedInputs | null;
  /** one piece only: the savings folder, the cost bar as a card, or the workings (breakdown, by day, settled units) */
  part?: 'all' | 'hero' | 'bar' | 'detail';
  /** the month chain under the folder; the review page draws its own at the top */
  showChain?: boolean;
  /** the 'Total IEX cost incl. CSS, by day' card */
  showDaily?: boolean;
  /** the settled units, STU loss and wheeling loss tiles */
  showUnits?: boolean;
  /** the 'Where the final grid cost went' bar at the top of 'How the savings add up' */
  showBar?: boolean;
  /** the 'FPPA' chip in the breakdown card's header */
  showFppa?: boolean;
  /** the 'Settled … MWh' and 'UPSLDC · Version' chips in the time-of-day card's header */
  showTodChips?: boolean;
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
  // IEX cost, day by day: the uploaded IEX obligation report, else ergOS's statement, else the day's trades
  const ob = inputs?.obligation;
  const stmtDays = ob ? ob.reportDays - ob.uploadedDays : 0;
  const sourcesNote = ob ? [
    ob.uploadedDays ? `${ob.uploadedDays} day${ob.uploadedDays === 1 ? '' : 's'} from IEX obligation reports` : null,
    stmtDays ? `${stmtDays} from ergOS statements` : null,
    ob.missing.length ? `${ob.missing.length} from trades` : null,
  ].filter(Boolean).join(' · ') : '';
  const missingRs = ob ? ob.missing.reduce((a, m) => a + m.costRs, 0) : 0;
  const missingDays = ob?.missing.map((m) => dayMon(m.date)).join(', ') ?? '';
  // IEX cost before CSS (the obligation reports); realisedSavings adds CSS on UPSLDC's settled inter-state units (A)
  const pf = inputs?.powerFactor ?? POWER_FACTOR;
  const so = inputs?.setOff ?? null;
  const sv = realisedSavings({ periods: periodsIn, intra, inter, pf, iexCostRs: ob ? ob.costRs : inputs?.billing.exchangeCostRs ?? 0, setOffGridRs: so?.gridRs ?? null });
  const periodSum = (k: 'fppaCostRs' | 'edCostRs' | 'finalGridCostRs') => sv.periods.reduce((a, p) => a + (p[k] ?? 0), 0);
  // the grid the DISCOM set off: the settled units' grid cost less what it didn't set off (its cap and window moves)
  const offGridRs = sv.setOffGridRs ?? sv.gridCostRs;
  const soFrom = so ? (so.source === 'bill' ? `the ${useMonth} bill${so.billNo ? ` ${so.billNo}` : ''}` : `the plant meter for ${useMonth}, by the DISCOM’s rules`) : '';
  const soParts = so ? [
    so.overCap > 0.5 ? `${kwh(so.overCap)} over ${monthLabel(inputs!.month)}’s use in its window (lapsed)` : null,
    so.left > 0.5 ? `${kwh(so.left)} no window could use` : null,
    so.moved > 0.5 ? `${kwh(so.moved)} credited to other windows at their ToD rates` : null,
  ].filter(Boolean).join(' · ') : '';
  const iexCost = sv.iexTotalRs;
  const fppaValues = [...new Set(tariffs.filter((x) => x.todRate != null).map((x) => +x.fppaPct.toFixed(2)))];
  const fppa = fppaValues.length === 1 ? `${fppaValues[0]}%` : fppaValues.length ? 'per ToD slot' : '—';
  const tariffMonth = inputs ? monthLabel(inputs.tariffMonth) : billMonth;
  const tariffFrom = inputs?.tariffFrom ? monthLabel(inputs.tariffFrom) : null;
  const todMonth = inputs ? monthLabel(inputs.todMonth) : useMonth;
  const mixedPeriods = rows.filter((_, i) => tariffs[i]!.mixed).map((r) => periodLabel(r.time_period));
  const fp = inputs?.fppa;
  const fppaFrom = fp?.from ? monthLabel(fp.from) : null;
  const fppaSource = !fp ? null
    : fp.source === 'override' ? `${fp.tariffName ? `${fp.tariffName} · ` : ''}${fppaFrom}’s FPPA, set by Joulewise (the tariff data has ${fp.tariffPct != null ? `${+fp.tariffPct.toFixed(2)}%` : 'none'})`
      : fp.source === 'plant' ? `${fp.tariffName ? `${fp.tariffName} · ` : ''}plant’s tariff for ${fppaFrom}`
        : fp.source === 'master' ? `${fp.tariffName ? `${fp.tariffName} · ` : ''}DISCOM master tariff for ${fppaFrom}`
          : fp.source === 'plant-earlier' ? `none published for ${tariffMonth}; carried from the plant’s ${fppaFrom} tariff data`
            : `none published for ${tariffMonth}, so 0%`;
  const slotsNote = `${tariffFrom ?? todMonth}’s ToD slots (the month the bill is issued), from the tariff master`;
  const tr = inputs?.trades;
  const b = inputs?.billing;
  // the IEX table's cost particulars: the obligation reports' parts (on the kWh they cover), any day priced from its
  // trades, then CSS on the units settled. Its total over the units settled is the average landed rate.
  const reportKwh = ob?.reportKwh ?? 0;
  const partRows: CostRow[] = ob ? ([
    ['Energy (exchange price)', ob.parts.energy], ['CTU transmission', ob.parts.ctu], ['STU transmission', ob.parts.stu],
    ['Distribution', ob.parts.distribution], ['Scheduling (NLDC + SLDC)', ob.parts.scheduling], ['IEX fees', ob.parts.fees], ['GST', ob.parts.gst],
  ] as [string, number][]).filter(([, v], i) => i === 0 || Math.abs(v) >= 0.5).map(([label, v]) => ({ label, kwh: reportKwh, rs: v })) : [];
  const unitemised = ob ? ob.parts.total - Object.entries(ob.parts).filter(([k]) => k !== 'total').reduce((a, [, v]) => a + v, 0) : 0;
  const iexRows: CostRow[] = [
    ...partRows,
    ...(Math.abs(unitemised) >= 1 ? [{ label: 'Not itemised in the reports', kwh: reportKwh, rs: unitemised }] : []),
    ...(ob?.missing.length ? [{ label: `No report (${missingDays}): trades’ landed cost`, kwh: ob.missing.reduce((a, m) => a + m.kwh, 0), rs: missingRs }] : []),
    ...(!ob ? [{ label: 'IEX cost (billing history)', kwh: b?.exchangeKwh ?? null, rs: sv.iexCostRs }] : []),
    { label: `CSS · ₹${CSS_RATE} per unit settled`, kwh: sv.iexSettledKwh, rs: sv.cssRs },
  ];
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
  const savingsFormula = <Mono>Savings = Final grid cost − Solar cost − IEX cost incl. CSS<br />Final grid cost = Grid cost + FPPA cost + ED cost</Mono>;
  const savingsWorking = <Mono>= {rs(sv.finalGridCostRs)} − {rs(sv.solarCostRs)} − {rs(iexCost)}<br />= {rs(sv.savingsRs)}</Mono>;

  const hero = (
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
            ? `No DISCOM ToD tariff for ${todMonth}, so the grid cost can’t be worked out.`
            : <>Final grid {rs(sv.finalGridCostRs)} − solar {rs(sv.solarCostRs)} − IEX {rs(iexCost)}</>}
        </p>
      </div>
      {sv.finalGridCostRs
        ? <Track value={paidRs / sv.finalGridCostRs}
          left={`Paid ${rs(paidRs)}`} leftNote="Solar and IEX"
          right={`Final grid ${rs(sv.finalGridCostRs)}`} rightNote="What the DISCOM would have billed" />
        : null}
    </Folder>
  );
  const bar = sv.finalGridCostRs && sv.savingsRs != null ? (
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
  ) : null;
  if (part === 'hero') return hero;
  if (part === 'bar') return bar ? (
    <Card title={`What the ${billMonth} bill’s power cost`} sub={`${so ? `${kwh(so.units)} kVAh set off by the DISCOM` : `${kwh(sv.baseKwh)} kWh settled`} · all from the grid at ${rs(sv.finalGridCostRs)}, against ${rs(paidRs)} paid for solar and IEX`} className="ecv-sb-cost">
      {bar}
    </Card>
  ) : null;

  return (
    <>
      {part === 'all' ? <div className="ecv-settle-row">
        <div className="ecv-month-card">
          {hero}
          {showChain ? <MonthChain plain steps={billChainSteps(bill)} /> : null}
        </div>

        {showUnits ? <div className="ecv-tiles ecv-tiles--stack">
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
        </div> : null}
      </div> : null}

      <Card title="How the savings add up"
        sub={`${plantName} · grid at ${tariffFrom ?? todMonth}’s DISCOM ToD rates (bill issued ${todMonth}; tariff master), FPPA for ${tariffMonth} · solar and IEX for ${useMonth}`}
        actions={showFppa ? <Chip tone={fp && fp.source !== 'plant' && fp.source !== 'master' ? 'warning' : 'default'}>FPPA {fppa}</Chip> : undefined}
        className="ecv-sv-card">
        {showBar && part === 'all' ? bar : null}

        <div className="ecv-sum" role="group" aria-label="Final grid cost breakdown">
          {so ? (
            <div className="ecv-sum__item">
              <span className="ecv-sum__label">Grid cost set off by the DISCOM
                <Info label="How the grid cost set off is worked out" place="down-left">
                  <Mono>Grid cost set off = Σ(units set off in each ToD window × its ToD rate)<br />{so.windows.map((w) => <span key={w.label}>{w.label}: {kwh(w.units)} × {rate(w.rate)} = {rs(w.gridRs)}<br /></span>)}= {rs(so.gridRs)}</Mono>
                  <span className="ecv-info__note">From {soFrom}. Each window’s open access is capped at its consumption in the open access month; the rest lapses. A window’s leftover is credited to windows that drew on the grid, value for value at their ToD rates.{soParts ? ` ${soParts}.` : ''} Every settled unit at the ToD rates would be {rs(sv.gridCostRs)}; the period table below works that out.</span>
                </Info></span>
              <b>{rs(so.gridRs)}</b>
              <span className="ecv-sum__foot">{kwh(so.units)} kVAh, {so.source === 'bill' ? 'from the bill' : 'from the meter, by the DISCOM’s rules'}{so.overCap > 0.5 ? ` · ${kwh(so.overCap)} lapsed` : ''}</span>
            </div>
          ) : (
            <div className="ecv-sum__item">
              <span className="ecv-sum__label">Grid cost
                <Info label="How the grid cost is worked out" place="down-left">
                  <Mono>Grid cost = Σ(Base grid ToD consumption × ToD rate)<br />= {kwh(sv.baseKwh)} kWh across {sv.periods.length} ToD periods<br />= {rs(sv.gridCostRs)}</Mono>
                  <span className="ecv-info__note">The DISCOM’s energy charge for the settled units, before duty and FPPA. Each period’s working is in the table below.</span>
                </Info></span>
              <b>{rs(sv.gridCostRs)}</b>
              <span className="ecv-sum__foot">{kwh(sv.baseKwh)} kWh at {tariffFrom ?? todMonth}’s ToD rates</span>
            </div>
          )}
          <span className="ecv-sum__op" aria-hidden="true">+</span>
          <div className="ecv-sum__item">
            <span className="ecv-sum__label">FPPA cost
              <Info label="How the FPPA cost is worked out" place="down-left">
                <Mono>FPPA cost = Grid cost{so ? ' set off' : ''} × FPPA charge<br />= {rs(offGridRs)} × {fppa}<br />= {rs(sv.fppaCostRs)}</Mono>
                {fppaSource ? <span className="ecv-info__note">FPPA: {fppaSource}.</span> : null}
              </Info></span>
            <b>{rs(sv.fppaCostRs)}</b>
            <span className="ecv-sum__foot">FPPA {fppa} of grid cost{so ? ' set off' : ''}</span>
          </div>
          <span className="ecv-sum__op" aria-hidden="true">+</span>
          <div className="ecv-sum__item">
            <span className="ecv-sum__label">ED cost
              <Info label="How the ED cost is worked out" place="down-left">
                <Mono>ED cost = (Grid cost{so ? ' set off' : ''} + FPPA cost) × ED charge<br />= ({rs(offGridRs)} + {rs(sv.fppaCostRs)}) × {ED}<br />= {rs(sv.edCostRs)}</Mono>
              </Info></span>
            <b>{rs(sv.edCostRs)}</b>
            <span className="ecv-sum__foot">Electricity duty · {ED} of grid + FPPA</span>
          </div>
          <span className="ecv-sum__op" aria-hidden="true">=</span>
          <div className="ecv-sum__item ecv-sum__item--strong">
            <span className="ecv-sum__label">Final grid cost
              <Info label="How the final grid cost is worked out">
                <Mono>Final grid cost = Grid cost{so ? ' set off' : ''} + FPPA cost + ED cost<br />= {rs(offGridRs)} + {rs(sv.fppaCostRs)} + {rs(sv.edCostRs)}<br />= {rs(sv.finalGridCostRs)}</Mono>
              </Info></span>
            <b>{rs(sv.finalGridCostRs)}</b>
            <span className="ecv-sum__foot">What the DISCOM would have billed</span>
          </div>
        </div>

        <div className="ecv-sum" role="group" aria-label="Savings breakdown">
          <div className="ecv-sum__item ecv-sum__item--strong">
            <span className="ecv-sum__label">Final grid cost</span>
            <b>{rs(sv.finalGridCostRs)}</b>
            <span className="ecv-sum__foot">Grid + FPPA + ED</span>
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
            <span className="ecv-sum__label"><span className="ecv-key ecv-key--iex" aria-hidden="true" />Total IEX cost incl. CSS
              <Info label="How the total IEX cost is worked out" place="down-left">
                {ob ? <Mono>
                  IEX cost = Σ each day’s obligation report total{ob.missing.length ? <> + days with no report, at their trades’ cost</> : null}<br />
                  = {rs(ob.reportRs)}{ob.missing.length ? <> + {rs(missingRs)}</> : null} = {rs(ob.costRs)}<br />
                  IEX settled = A × {K_STU} × {K_WHEEL} × 1000<br />
                  = {mwh(inter)} × {K_STU} × {K_WHEEL} × 1000 = {kwh2(sv.iexSettledKwh)} kWh<br />
                  CSS = {kwh2(sv.iexSettledKwh)} × ₹{CSS_RATE} = {rs(sv.cssRs)}<br />
                  Total = {rs(sv.iexCostRs)} + {rs(sv.cssRs)} = {rs(iexCost)}
                </Mono> : <Mono>IEX cost = {rs(sv.iexCostRs)}<br />CSS = {kwh2(sv.iexSettledKwh)} kWh × ₹{CSS_RATE} = {rs(sv.cssRs)}<br />Total = {rs(iexCost)}</Mono>}
                <span className="ecv-info__note">{ob ? <>{sourcesNote}. A report’s total is energy at the exchange price, CTU, STU and distribution charges, NLDC/SLDC scheduling, IEX fees and GST; CSS is ₹{CSS_RATE} per kWh on the IEX units settled: UPSLDC’s inter-state share (A) after {STU} STU and {WHEEL} wheeling losses.</> : <>The Billing page’s figure for {useMonth}, plus CSS on UPSLDC’s settled inter-state units.</>}</span>
              </Info></span>
            <b>{rs(iexCost)}</b>
            <span className="ecv-sum__foot">{`${rs(sv.iexCostRs)} IEX + ${rs(sv.cssRs)} CSS on ${kwh2(sv.iexSettledKwh)} kWh`}</span>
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
        {tariffFrom ? <p className="ecv-footnote ecv-muted">{todMonth}’s DISCOM tariff isn’t in the master yet, so the grid is priced at {tariffFrom}’s.</p> : null}

        <details className="ecv-howcalc ecv-sv-howcalc">
          <summary>Savings = final grid cost − solar cost − IEX cost incl. CSS.<span>How each figure is worked out</span></summary>
          <dl className="ecv-sv-defs">
            <div><dt>Final grid cost</dt><dd>Grid cost + FPPA cost + ED cost</dd></div>
            <div><dt>Grid cost</dt><dd>Each ToD period’s base consumption (settled units × 1000 ÷ PF {pf}, {useMonth}’s power factor) × its ToD rate, on {slotsNote}. A period takes the rate of the slot it starts in, never an average</dd></div>
            <div><dt>ED cost</dt><dd>(Grid cost + FPPA cost) × {ED} electricity duty</dd></div>
            <div><dt>FPPA cost</dt><dd>Grid cost × {fppa}{fppaSource ? ` (${fppaSource})` : ''}</dd></div>
            <div><dt>Solar cost</dt><dd>₹{SOLAR_RATE} × intra-state units (B) after {STU} STU and {WHEEL} wheeling losses</dd></div>
            <div><dt>IEX cost incl. CSS</dt><dd>Each {useShort} day’s IEX Daily Obligation Report total (energy, transmission, scheduling, fees and GST): the uploaded report, else ergOS’s statement{ob?.missing.length ? `; ${missingDays} (no report) at the trades’ landed cost` : ''}; plus CSS at ₹{CSS_RATE} per kWh on the IEX units settled, UPSLDC’s inter-state share (A) after {STU} STU and {WHEEL} wheeling losses</dd></div>
          </dl>
        </details>

        <h4 className="ecv-sv-sub">Grid cost by time of day</h4>
        <div className="ecv-table-wrap ecv-settle-table">
          <table className="ecv-table">
            <thead>
              <tr>
                <th>Time period</th>
                <th className="num">Settled units<small>MWh</small></th>
                <th className="num"><span className="ecv-th-info">Base grid ToD consumption
                  <Info label="How base grid ToD consumption is worked out">
                    <Mono>Base = settled units × 1000 ÷ PF<br />PF = {pf} ({useMonth})</Mono>
                  </Info></span><small>kVAh</small></th>
                <th className="num">ToD rate<small>₹/kVAh · issued {tariffFrom ?? todMonth} · tariff master</small></th>
                <th className="num">Grid cost<small>₹ · base × ToD rate</small></th>
                <th className="num"><span className="ecv-th-info">FPPA cost
                  {fppaSource ? <Info label="Where the FPPA comes from"><Mono>FPPA cost = Grid cost × {fppa}</Mono><span className="ecv-info__note">FPPA: {fppaSource}.</span></Info> : null}</span><small>₹ · {fppa}</small></th>
                <th className="num">ED cost<small>₹ · {ED} of grid + FPPA</small></th>
                <th className="num ecv-th-accent">Final grid cost<small>₹</small></th>
              </tr>
            </thead>
            <tbody>
              {sv.periods.map((p, i) => (
                <tr key={p.label}>
                  <td className="nowrap">{periodLabel(p.label)}{tariffs[i]!.tod ? <span className="ecv-muted ecv-tod"> · {tariffs[i]!.tod}{tariffs[i]!.mixed ? ' (slot it starts in)' : ''}</span> : null}</td>
                  <td className="num">{mwh(p.settled)}</td>
                  <td className="num">{kwh(p.baseKwh)}</td>
                  <td className="num">{rate(p.todRate)}</td>
                  <td className="num">{rs(p.gridCostRs)}</td>
                  <td className="num">{rs(p.fppaCostRs)}</td>
                  <td className="num">{rs(p.edCostRs)}</td>
                  <td className="num"><span className="ecv-td-info"><b>{rs(p.finalGridCostRs)}</b>
                    <Info label={`Final grid cost for ${periodLabel(p.label)}`} place="side">
                      <Mono>Base = {mwh(p.settled)} × 1000 ÷ {pf} = {kwh(p.baseKwh)} kWh<br />Grid = {kwh(p.baseKwh)} × {rate(p.todRate)} = {rs(p.gridCostRs)}<br />FPPA = {rs(p.gridCostRs)} × {fppa} = {rs(p.fppaCostRs)}<br />ED = ({rs(p.gridCostRs)} + {rs(p.fppaCostRs)}) × {ED} = {rs(p.edCostRs)}<br />Final = {rs(p.gridCostRs)} + {rs(p.fppaCostRs)} + {rs(p.edCostRs)} = {rs(p.finalGridCostRs)}</Mono>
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
                <td className="num">{rs(so ? periodSum('fppaCostRs') : sv.fppaCostRs)}</td>
                <td className="num">{rs(so ? periodSum('edCostRs') : sv.edCostRs)}</td>
                <td className="num ecv-accent">{rs(so ? periodSum('finalGridCostRs') : sv.finalGridCostRs)}</td>
              </tr>
              {so && sv.notSetOffRs != null ? (
                <tr className="ecv-sv-cost__memo">
                  <td colSpan={4}>Set off by the DISCOM: {kwh(so.units)} kVAh{soParts ? ` (${soParts})` : ''}</td>
                  <td className="num">{rs(sv.setOffGridRs)}</td>
                  <td className="num">{rs(sv.fppaCostRs)}</td>
                  <td className="num">{rs(sv.edCostRs)}</td>
                  <td className="num ecv-accent">{rs(sv.finalGridCostRs)}</td>
                </tr>
              ) : null}
            </tfoot>
          </table>
        </div>

        <div className="ecv-sv-panels">
          <section className="ecv-sv-panel" aria-label={`IEX in ${useMonth}`}>
            <h4 className="ecv-sv-sub ecv-sv-sub--icon"><span className="ecv-sv-ico" data-series="iex"><Icon name="exchange" size={18} /></span>IEX · {useMonth}</h4>
            <CostTable caption={`IEX cost particulars, ${useMonth}`} rows={iexRows} total={{
              label: 'Total IEX landed cost incl. CSS', kwh: sv.iexSettledKwh, rs: iexCost,
              note: `Avg landed rate = total ÷ IEX units settled (A after ${STU} STU and ${WHEEL} wheeling losses)`,
            }} memo={[
              { label: 'Traded volume (cleared)', kwh: tr && tr.clearedKwh ? tr.clearedKwh : null },
              { label: 'Delivered to the plant (meter)', kwh: b && b.exchangeKwh ? b.exchangeKwh : null },
            ]} />
            <p className="ecv-sv-meta">{ob ? `${ob.uploadedDays} IEX report${ob.uploadedDays === 1 ? '' : 's'}${stmtDays ? ` · ${stmtDays} ergOS statement${stmtDays === 1 ? '' : 's'}` : ''}${ob.missing.length ? ` · no report for ${missingDays}` : ''}` : 'No obligation reports'}{tr && tr.days ? ` · ${tr.days} trade days, ${formatRange(tr.from!, tr.to!)}` : ''}</p>
          </section>
          <section className="ecv-sv-panel" aria-label={`Solar in ${useMonth}`}>
            <h4 className="ecv-sv-sub ecv-sv-sub--icon"><span className="ecv-sv-ico" data-series="solar"><Icon name="solar" size={18} /></span>Solar · {useMonth}</h4>
            <CostTable caption={`Open access solar cost particulars, ${useMonth}`} rows={[
              { label: `Solar energy (B after ${STU} STU and ${WHEEL} wheeling losses)`, kwh: sv.solarKwh, rs: sv.solarCostRs },
            ]} total={{
              label: 'Total OA solar cost', kwh: sv.solarKwh, rs: sv.solarCostRs,
              note: `Avg solar rate = total ÷ solar units priced (₹${SOLAR_RATE} / kWh tariff)`,
            }} memo={[
              { label: 'Generation (meter)', kwh: b && b.solarKwh ? b.solarKwh : null },
              { label: 'Used by the plant', kwh: b && b.solarKwh ? b.solarUsedKwh : null },
              { label: 'Surplus', kwh: b && b.solarKwh ? b.solarSurplusKwh : null },
            ]} />
          </section>
        </div>
      </Card>

      {showDaily && ob && (ob.days.length || ob.missing.length) ? (
        <Card title="Total IEX cost incl. CSS, by day"
          sub={`${plantName} · OA month ${useMonth} · ${sourcesNote}`}
          actions={<Chip tone="accent">Total incl. CSS {rs(iexCost)}</Chip>}>
          <div className="ecv-table-wrap ecv-settle-table">
            <table className="ecv-table ecv-obl-cost">
              <thead>
                <tr>
                  <th>Day</th>
                  <th>Source</th>
                  <th className="num">Traded<small>kWh</small></th>
                  <th className="num">Energy<small>₹</small></th>
                  <th className="num">CTU<small>₹</small></th>
                  <th className="num">STU<small>₹</small></th>
                  <th className="num">Distribution<small>₹</small></th>
                  <th className="num">Scheduling<small>NLDC + SLDC, ₹</small></th>
                  <th className="num">IEX fees<small>₹</small></th>
                  <th className="num">GST<small>₹</small></th>
                  <th className="num ecv-th-accent">IEX cost<small>report total, ₹</small></th>
                </tr>
              </thead>
              <tbody>
                {[...ob.days.map((d) => ({ date: d.date, d, m: null })), ...ob.missing.map((m) => ({ date: m.date, d: null, m }))]
                  .sort((x, y) => x.date.localeCompare(y.date))
                  .map(({ date, d, m }) => d ? (
                    <tr key={date}>
                      <td className="nowrap">{dayMon(date)}</td>
                      <td className="nowrap">{d.source === 'report' ? <span className="ecv-obl-cost__src">IEX report · {d.markets}</span> : <span className="ecv-obl-cost__src is-ergos">ergOS statement</span>}</td>
                      <td className="num">{kwh(d.kwh)}</td>
                      <td className="num">{rs(d.energy)}</td>
                      <td className="num">{rs(d.ctu)}</td>
                      <td className="num">{rs(d.stu)}</td>
                      <td className="num">{rs(d.distribution)}</td>
                      <td className="num">{rs(d.scheduling)}</td>
                      <td className="num">{rs(d.fees)}</td>
                      <td className="num">{rs(d.gst)}</td>
                      <td className="num"><b>{rs(d.total)}</b></td>
                    </tr>
                  ) : (
                    <tr key={date} className="is-missing">
                      <td className="nowrap">{dayMon(date)}</td>
                      <td className="nowrap"><span className="ecv-obl-cost__src is-trades">Trades</span></td>
                      <td className="num">{kwh(m!.kwh)}</td>
                      <td colSpan={7} className="ecv-obl-cost__none">No obligation report · priced at the trades’ landed cost</td>
                      <td className="num"><b>{rs(m!.costRs)}</b></td>
                    </tr>
                  ))}
              </tbody>
              <tfoot>
                <tr>
                  <td>Total</td>
                  <td></td>
                  <td className="num">{kwh(ob.reportKwh + ob.missing.reduce((a, m) => a + m.kwh, 0))}</td>
                  <td className="num">{rs(ob.parts.energy)}</td>
                  <td className="num">{rs(ob.parts.ctu)}</td>
                  <td className="num">{rs(ob.parts.stu)}</td>
                  <td className="num">{rs(ob.parts.distribution)}</td>
                  <td className="num">{rs(ob.parts.scheduling)}</td>
                  <td className="num">{rs(ob.parts.fees)}</td>
                  <td className="num">{rs(ob.parts.gst)}</td>
                  <td className="num">{rs(sv.iexCostRs)}</td>
                </tr>
                <tr className="ecv-obl-cost__extra">
                  <td colSpan={10}>CSS · ₹{CSS_RATE} × {kwh2(sv.iexSettledKwh)} kWh settled (UPSLDC inter-state {mwh(inter)} MWh × {K_STU} × {K_WHEEL})</td>
                  <td className="num">{rs(sv.cssRs)}</td>
                </tr>
                <tr className="ecv-obl-cost__extra">
                  <td colSpan={10}>Total IEX cost incl. CSS</td>
                  <td className="num">{rs(iexCost)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          <p className="ecv-clientnote ecv-obl-cost__note">
            Each day is taken from its IEX Daily Obligation Report (all its markets), else from ergOS’s daily statement, where energy is the total less the charges.
            {ob.missing.length ? ` ${missingDays} had IEX trades but neither, so ${ob.missing.length === 1 ? 'it is' : 'they are'} priced at the trades’ landed cost (${rs(missingRs)}).` : ''}
            {` CSS is ₹${CSS_RATE} per kWh on the IEX units settled for ${useMonth}: UPSLDC’s inter-state share (A) after ${STU} STU and ${WHEEL} wheeling losses.`}
          </p>
        </Card>
      ) : null}

      <Card title="Settled units by time of day"
        sub={`${plantName} · OA month ${useMonth} · Consumption month ${billMonth}`}
        actions={showTodChips ? <>
          <Chip tone="accent">Settled {mwh(t.settled)} MWh</Chip>
          {version != null ? <Chip>UPSLDC · Version {version}</Chip> : null}
        </> : undefined}>
        <div className="ecv-table-wrap ecv-settle-table">
          <table className="ecv-table">
            <thead>
              <tr>
                <th>Time period</th>
                <th className="num">IEX (A)<small>MWh</small></th>
                <th className="num">OA Solar (B)<small>MWh</small></th>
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
      </Card>
    </>
  );
}
