import { Suspense, type ReactNode } from 'react';
import { requireUser } from '@/lib/auth';
import { withUser } from '@/lib/db';
import { rememberedScope } from '@/lib/remembered';
import { loadScope, resolveSelection } from '@/lib/queries/scope';
import { syncLagMinutes } from '@/lib/queries/sync';
import { lastReading } from '@/lib/queries/plant-load';
import { energyAccountSpan } from '@/lib/queries/upsldc';
import { loadExcessHistory, loadSettlement, type ExcessBill } from '@/lib/queries/settlement';
import { loadSpec } from '@/lib/dashboard/load';
import { addMonths, billFor, billOfTrade, monthLabel, resolveBillMonth } from '@/lib/bill-month';
import { monthChoices } from '@/lib/month-period';
import { STU_LOSS, WHEELING_LOSS, keepFactor, netMeteredSlot, pctLabel, periodLabel, type SettlementFigures } from '@/lib/settled';
import { currentBlock, formatDayMonth, formatRange, istToday } from '@/lib/time';
import { inr } from '@/lib/format';
import { href, one, type SP } from '@/lib/page-params';
import { Shell } from '@/components/shell/Shell';
import { ScopeBar } from '@/components/shell/ScopeBar';
import { EnergyModes } from '@/components/shell/EnergyTime';
import { MonthPicker } from '@/components/shell/MonthPicker';
import { WidgetCell, WidgetGrid } from '@/components/widgets/WidgetGrid';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { Empty, Notice } from '@/components/ui/Empty';
import { Icon } from '@/components/ui/Icon';
import { InfoTip } from '@/components/ui/InfoTip';
import { StatTile } from '@/components/ui/StatTile';
import { SettlementProfile } from '@/components/charts/SettlementChart';
import { NettedTodChart, type NettedSlotProps } from '@/components/charts/NettedTodChart';
import { loadHistory } from '@/lib/queries/history';
import { Folder, Sheet } from '@/components/ui/Folder';
import { Track } from '@/components/ui/Track';

// Energy → Settlement: IEX and solar from the OA month, after STU and wheeling losses, settled against the
// consumption month's metered demand, per UPSLDC time period and per ToD window of the DISCOM's bill: the same
// windows as the Overview's OA buckets, so the two agree. Picked by bill, like Realised savings: the Sep 2026 bill =
// Aug OA units → Sep consumption, issued in October.

const kwh = (v: number) => inr(Math.round(v));
const mwh = (v: number) => inr(v, 3);
const mwhTile = (kwhV: number) => inr(kwhV / 1000, 2);
const share = (part: number, whole: number) => (whole > 0 ? `${((part / whole) * 100).toFixed(1)}%` : '—');
const SLOT: Record<string, string> = { 'off-peak': 'Off-peak', normal: 'Normal', peak: 'Peak', other: 'No ToD window' };
const STU = pctLabel(STU_LOSS), WHEEL = pctLabel(WHEELING_LOSS);
const KEEP = ((1 - STU_LOSS) * (1 - WHEELING_LOSS)).toFixed(4);
const Mono = ({ children }: { children: ReactNode }) => <span className="ecv-info__mono">{children}</span>;
const EPS = 0.5;
const signed = (v: number) => (Math.abs(v) < EPS ? '0' : `${v > 0 ? '+' : '−'}${inr(Math.round(Math.abs(v)))}`);
const rs = (v: number | null) => (v == null ? '—' : `₹${inr(Math.round(v))}`);
const slotList = (slots: string[]) => slots.map((x) => SLOT[x] ?? x).join(', ');

export async function SettlementView({ sp }: { sp: SP }) {
  const user = await requireUser('view_today');
  const today = istToday();
  const current = today.slice(0, 7);
  const asked = resolveBillMonth({ bill: one(sp.bill) }, today);

  const view = await withUser(user.id, async (q) => {
    const scope = await loadScope(q);
    const sel = resolveSelection(scope, { client: sp.client, plant: sp.plant }, await rememberedScope());
    const lag = await syncLagMinutes(q);
    if (!sel) return { scope, sel: null, lag } as const;
    const plantId = sel.plant.plant_id;
    const [loaded, dataTo, span] = await Promise.all([loadSpec(q, sel.client.client_id), lastReading(q, plantId), energyAccountSpan(q, plantId)]);
    const { latest: latestAccount, first: firstAccount } = span;
    let bm = asked;
    let data = await loadSettlement(q, plantId, bm);
    let fellBack = false;
    // no bill in the URL and none loaded for this month's yet: the latest loaded, as Realised savings does
    if (!data && latestAccount && !bm.explicit && billOfTrade(`${latestAccount}-01`) <= current) {
      bm = billFor('realised', billOfTrade(`${latestAccount}-01`), today);
      data = await loadSettlement(q, plantId, bm);
      fellBack = true;
    }
    // the bills history streams in after the page (HistorySection), in its own read
    return { scope, sel, lag, loaded, dataTo, bm, data, fellBack, latestAccount, firstAccount } as const;
  });

  if (!view.sel) {
    return (
      <Shell user={user} page="energy" energy="settlement" title={['ToD', 'settlement']} liveBlock={currentBlock()} syncLag={view.lag} themeMode="light">
        <Empty title="No plants are assigned to your account yet" icon="factory">Ask your Joulewise contact to map your plants.</Empty>
      </Shell>
    );
  }
  const { sel, loaded, bm, data, fellBack, latestAccount, firstAccount } = view;
  const base = { client: sel.client.client_id, plant: sel.plant.plant_id };
  const billHref = (b?: string) => href('/energy', { ...base, view: 'settlement', bill: b && b !== current ? b : null });
  const keep: Record<string, string> = { view: 'settlement', ...(asked.explicit ? { bill: asked.bill } : {}) };
  const firstBill = firstAccount ? billOfTrade(`${firstAccount}-01`) : null;
  const billMonths = monthChoices(`${current}-01`, 36, firstBill && firstBill < bm.bill ? `${firstBill}-01` : `${bm.bill}-01`);
  const billOptions = (billMonths.includes(bm.bill) ? billMonths : [...billMonths, bm.bill])
    .map((m) => ({ month: m, label: `${monthLabel(m)} bill`, href: billHref(m) }));
  const accountBill = latestAccount ? billOfTrade(`${latestAccount}-01`) : null;

  const oa = monthLabel(addMonths(bm.bill, -1));
  const use = monthLabel(bm.bill);
  const issue = monthLabel(addMonths(bm.bill, 1));
  const short = (m: string) => m.split(' ')[0];

  const controls = <>
    <EnergyModes client={sel.client.client_id} plant={sel.plant.plant_id} mode="settlement" date={today} today={today} />
    <MonthPicker month={bm.bill} options={billOptions} />
  </>;
  const below = (
    <p className="ecv-clientnote ecv-billnote">
      The {use} bill settles IEX and solar power from {oa} against {use}’s consumption, window by window, in the DISCOM bill’s ToD windows. The bill is issued in {issue}.
      Settled units are what reaches the meter after {STU} STU and {WHEEL} wheeling losses.
    </p>
  );

  const scopeBar = (withNote = true, ctl: ReactNode = controls) => (
    <ScopeBar scope={view.scope} client={sel.client} plant={sel.plant} denied={sel.denied}
      clientHref={(c) => href('/energy', { client: c.client_id, ...keep })}
      plantHref={(p) => href('/energy', { client: sel.client.client_id, plant: p.plant_id, ...keep })}
      controls={ctl} below={withNote ? below : undefined} sticky={controls} />
  );

  if (!data) {
    return (
      <Shell user={user} page="energy" energy="settlement" title={['ToD', 'settlement']} liveBlock={currentBlock()} syncLag={view.lag} themeMode={loaded.spec.theme.mode} dataTo={view.dataTo}>
        {scopeBar()}
        <Empty title={`No UPSLDC energy account for ${oa}`} icon="receipt">
          It hasn’t been loaded for {sel.plant.name} yet, so there’s nothing to settle against the {use} bill.
          {accountBill && accountBill !== bm.bill && accountBill <= current
            ? <> <a className="ecv-link" href={billHref(accountBill)}>Show the {monthLabel(accountBill)} bill</a>, the latest loaded.</> : null}
        </Empty>
        <Suspense fallback={null}>
          <HistorySection userId={user.id} plantId={sel.plant.plant_id} plant={sel.plant.name} billHref={billHref} current={bm.bill}
            exportHref={null} wrap={(card) => (
              <WidgetGrid palette={loaded.spec.theme.palette}>
                <WidgetCell span="full" type="settlement.history">{card}</WidgetCell>
              </WidgetGrid>
            )} />
        </Suspense>
      </Shell>
    );
  }

  const s = data.settlement;
  const t = s.total;
  const pf = s.pf;
  // whose ToD windows these are, for the captions
  const windowsOf = { bill: `the ${use} DISCOM bill’s ToD windows`, 'plant-bill': 'the DISCOM’s ToD windows, from the plant’s latest bill',
    upsldc: `UPSLDC’s time periods for ${use}`, season: 'the DISCOM’s ToD windows for the season', oa: `UPSLDC’s time periods for ${oa}` }[data.windowsFrom];
  const noMeter = data.days.withData === 0;
  const exportHref = `/api/export/settlement?plant=${sel.plant.plant_id}&bill=${bm.bill}`;

  // excess only means something against metered consumption
  const showExcess = !noMeter && t.excessKwh > EPS;
  const hasExcessIex = !noMeter && t.excessIexKwh > EPS;
  const iexRate = data.iex?.rate ?? null;
  const excessIexRs = hasExcessIex && iexRate != null ? t.excessIexKwh * iexRate : null;
  const excessSlots = s.slots.filter((x) => x.excessKwh > EPS).map((x) => x.slot);
  const excessIexSlots = s.slots.filter((x) => x.excessIexKwh > EPS).map((x) => x.slot);

  const download = (
    <a className="eg-btn eg-btn--primary ecv-sx-download" download href={exportHref}
      title="Excel workbook: By ToD window, By time period, Block-wise consumption and Bills with excess sheets">
      <Icon name="download" size={16} />Download Excel
    </a>
  );
  const smallDownload = (
    <a className="eg-btn eg-btn--sm ecv-sx-download" download href={exportHref} title="The same Excel workbook">
      <Icon name="download" size={14} />Excel
    </a>
  );
  // settled against consumption: the smaller of the two on the left of the track
  const settledFirst = t.settledKwh < t.demandKwh;
  const ratio = t.demandKwh > EPS ? t.settledKwh / t.demandKwh : null;
  const provisional = data.days.partial && !noMeter;
  const metered = noMeter ? 'No meter data' : `Metered ${formatRange(data.days.from, data.days.to)}`;
  const tag = provisional ? ' · provisional' : '';

  return (
    <Shell user={user} page="energy" energy="settlement" title={['ToD', 'settlement']} liveBlock={currentBlock()} syncLag={view.lag} themeMode={loaded.spec.theme.mode} dataTo={view.dataTo}>
      {fellBack ? <Notice>No UPSLDC energy account for {sel.plant.name} for {monthLabel(addMonths(asked.bill, -1))} yet. Showing the {use} bill, the latest one loaded.</Notice> : null}
      {noMeter ? <Notice>No meter data for {sel.plant.name} in {use}, so consumption and grid units can’t be worked out. The settled IEX and solar units are shown.</Notice> : null}
      {data.windowsFrom === 'bill' && !noMeter && !data.days.partial ? <Notice>Consumption here is from the plant meter. The DISCOM’s {use} bill can split the day differently between its windows, so grid and excess may differ from the bill; Overview shows the bill’s own figures.</Notice> : null}
      {scopeBar(false, <>{controls}{download}</>)}

      <div className={`ecv-sx${loaded.spec.theme.palette !== 'harmony' ? ` eg-pal-${loaded.spec.theme.palette}` : ''}`}>
      <section className="eg-card ecv-sx-chain" aria-label="How the months line up">
        <SxStep icon="exchange" kicker="OA month" month={oa} note="IEX bought and solar generated" />
        <span className="ecv-sx-chain__arrow" aria-hidden="true"><Icon name="arrow-right" size={18} /></span>
        <SxStep icon="bolt" kicker="Consumption month" month={use} note={noMeter ? 'No meter data yet' : `Metered ${formatRange(data.days.from, data.days.to)}${data.days.partial ? ' so far' : ''}`} />
        <span className="ecv-sx-chain__arrow" aria-hidden="true"><Icon name="arrow-right" size={18} /></span>
        <SxStep icon="receipt" kicker="Bill issued" month={issue} note="Settles each ToD window on its own" />
        {provisional ? <Chip tone="warning" lg><Icon name="clock" size={14} />Provisional</Chip> : <Chip tone="accent" lg><Icon name="check" size={14} />Final</Chip>}
      </section>

      <div className="ecv-sx-top">
        <Folder sheets={<Sheet kicker="Kept after losses"><b>× {KEEP}</b></Sheet>}>
          <div className="eg-folder__head">
            <h2 className="eg-folder__title">Settled at the meter</h2>
            <p className="eg-folder__sub">{sel.plant.name} · {use} bill</p>
          </div>
          <div className="ecv-sx-hero">
            <div>
              <div className="eg-overline ecv-on-folder-muted">IEX {mwhTile(t.iexKwh)} + solar {mwhTile(t.solarKwh)}</div>
              <div className="ecv-big">{mwhTile(t.settledKwh)}<span>MWh</span></div>
            </div>
            {ratio != null && !noMeter
              ? <Chip lg>{ratio >= 1 ? <><Icon name="arrow-up" size={14} />{ratio.toFixed(1)}× consumption{data.days.partial ? ' so far' : ''}</> : <>{(ratio * 100).toFixed(0)}% of consumption</>}</Chip>
              : null}
          </div>
          <div className="ecv-sx-losses">
            <SxLoss label="OA units (C)" value={mwhTile(t.cMwh * 1000)} note={`UPSLDC · ${short(oa)}`} />
            <SxLoss label={`STU loss ${STU}`} value={`−${mwhTile(t.stuLossKwh)}`} note="State transmission" />
            <SxLoss label={`Wheeling loss ${WHEEL}`} value={`−${mwhTile(t.wheelingLossKwh)}`} note="DISCOM network" />
            <SxLoss label="Settled" value={mwhTile(t.settledKwh)} note="At your meter" />
          </div>
          {!noMeter ? (settledFirst
            ? <Track value={t.settledKwh / Math.max(t.demandKwh, 1)} left={`Settled ${mwhTile(t.settledKwh)} MWh`} leftNote="IEX and solar"
                right={`Consumption ${mwhTile(t.demandKwh)} MWh`} rightNote={metered} />
            : <Track value={t.demandKwh / Math.max(t.settledKwh, 1)} left={`Consumption ${mwhTile(t.demandKwh)} MWh`} leftNote={metered}
                right={`Settled ${mwhTile(t.settledKwh)} MWh`} rightNote={`What ${short(use)} can use`} />) : null}
        </Folder>

        <div className="ecv-tiles ecv-sx-tiles">
          <StatTile series="demand" label={data.days.partial ? 'Consumption so far' : 'Consumption'} icon="bolt"
            date={noMeter ? use : `${formatRange(data.days.from, data.days.to)} · ${data.days.withData} of ${data.days.inRange} days`}
            value={noMeter ? '—' : mwhTile(t.demandKwh)} unit="MWh" foot={noMeter ? 'No meter data' : `${share(t.iexUsedKwh, t.demandKwh)} met by IEX`} />
          <StatTile series="grid" label="Grid after settlement" icon="grid"
            date={noMeter ? use : t.gridKwh > EPS ? slotList(s.slots.filter((x) => x.gridKwh > EPS).map((x) => x.slot)) : 'No window short'}
            value={noMeter ? '—' : mwhTile(t.gridKwh)} unit="MWh" foot={noMeter ? 'No meter data' : `${share(t.gridKwh, t.demandKwh)} of consumption`} />
          <StatTile series="iex" label="Excess IEX" icon="exchange"
            date={hasExcessIex ? slotList(excessIexSlots) + tag : 'Within consumption'}
            value={noMeter ? '—' : mwhTile(t.excessIexKwh)} unit="MWh"
            foot={excessIexRs != null ? `${rs(excessIexRs)} not consumed` : noMeter ? 'No meter data' : 'IEX is set against consumption first'}
            footChip={hasExcessIex && provisional ? <Chip tone="warning">Provisional</Chip> : undefined} />
          <StatTile series="solar" label="Excess solar" icon="solar"
            date={!noMeter && t.excessSolarKwh > EPS ? slotList(s.slots.filter((x) => x.excessSolarKwh > EPS).map((x) => x.slot)) + tag : 'Within consumption'}
            value={noMeter ? '—' : mwhTile(t.excessSolarKwh)} unit="MWh"
            foot={!noMeter && t.excessSolarKwh > EPS ? 'Can’t carry to another window' : noMeter ? 'No meter data' : 'All solar used'} />
        </div>
      </div>

      {provisional ? (
        <div className="ecv-banner ecv-banner--warn" role="status"><Icon name="clock" size={18} />
          <span><b>{use} isn’t over yet.</b> Consumption is metered to {formatDayMonth(data.days.to)}, so grid units grow{showExcess ? ' and the excess shrinks' : ''} as the month runs. Figures are final once {short(use)}’s meter data is complete.</span></div>
      ) : showExcess ? (
        <div className="ecv-banner ecv-banner--warn" role="status"><Icon name="exchange" size={18} />
          <span>The {use} bill settled <b>{kwh(t.excessKwh)} kWh</b> beyond consumption in {slotList(excessSlots)}
            {hasExcessIex ? <>, of which <b>{kwh(t.excessIexKwh)} kWh was IEX</b>{excessIexRs != null ? <> ({rs(excessIexRs)})</> : null}</> : <>, all of it solar</>}.
            {' '}Excess in one ToD window can’t be used in another.</span></div>
      ) : null}

      <Card title="Window by window"
        sub={`Each ToD window settles on its own, so one window’s surplus can’t cover another’s shortfall · IEX is set against consumption before solar · ${windowsOf} · each bar is scaled to its own window`}
        actions={<SxLegend metered={!noMeter} />}>
        <div className="ecv-sx-slots">
          {s.slots.map((x) => <SlotCard key={x.slot} f={x} name={SLOT[x.slot] ?? x.slot} hours={x.hours}
            window={[x.name, !x.periods.length ? 'no UPSLDC period' : sameHours(slotWindow(x.periods), x.slot) ? null : `UPSLDC ${slotWindow(x.periods)}`].filter(Boolean).join(' · ')}
            noMeter={noMeter} iexRate={iexRate} />)}
        </div>
      </Card>

      <Suspense fallback={<ConsumptionTodLoading use={use} />}>
        <ConsumptionTod userId={user.id} plantId={sel.plant.plant_id} plant={sel.plant.name} month={bm.bill} today={today} oa={oa}
          windows={s.slots.map((x) => ({ slot: x.slot, name: x.name ?? null, blocks: x.blocks ?? [] }))} windowsOf={windowsOf}
          mtdHref={href('/energy', { ...base, preset: 'mtd', month: bm.bill !== current ? bm.bill : null })} />
      </Suspense>

      <Card title="Average day"
        sub={`${sel.plant.name} · ${use}, average over ${data.days.withData || 1} day${data.days.withData === 1 ? '' : 's'} · settled units spread evenly over each UPSLDC period · ${windowsOf} shaded`}>
        <SettlementProfile demand={data.demandByBlock} iex={data.settledBlocks.iex} solar={data.settledBlocks.solar}
          days={data.days.withData} slotByBlock={data.slotByBlock}
          aria={`Average day in ${use}: consumption against settled IEX and solar, per 15-minute block`} />
      </Card>

      <Card title="Settlement by ToD window"
        sub={`kWh · ${windowsOf}${iexRate != null ? ` · excess IEX ₹ at ${oa}’s IEX cost per settled kWh plus ₹0.49 CSS` : ''}`}
        actions={smallDownload}>
        <div className="ecv-table-wrap">
          <table className="ecv-table ecv-sx-table">
            <thead>
              <tr>
                <th>ToD window</th><th className="num">IEX settled</th><th className="num">Solar settled</th>
                <th className="num">Consumed</th><th className="num">IEX used</th><th className="num">Solar used</th><th className="num">Grid</th>
                <th className="num"><span className="ecv-th-info">Excess IEX
                  <InfoTip label="How excess IEX is worked out"><Mono>Excess IEX = max(0, IEX settled − consumption)<br />₹ = excess IEX × {iexRate != null ? `₹${iexRate.toFixed(4)}` : 'IEX rate'} per kWh</Mono>
                    <span className="ecv-info__note">IEX is set against the window’s consumption before solar. The rate is {oa}’s IEX cost (obligation reports) ÷ IEX units settled, plus ₹0.49 CSS.</span></InfoTip></span></th>
                <th className="num">Excess IEX ₹</th>
                <th className="num"><span className="ecv-th-info">Excess solar
                  <InfoTip label="How excess solar is worked out"><Mono>Excess solar = max(0, settled − consumption) − excess IEX</Mono></InfoTip></span></th>
              </tr>
            </thead>
            <tbody>
              {s.slots.map((x) => (
                <tr key={x.slot}>
                  <th scope="row" className="nowrap">{SLOT[x.slot] ?? x.slot}{x.name ? <small>{x.name}</small> : null}</th>
                  <td className="num">{kwh(x.iexKwh)}</td>
                  <td className="num">{kwh(x.solarKwh)}</td>
                  <td className="num">{noMeter ? '—' : kwh(x.demandKwh)}</td>
                  <td className="num">{noMeter ? '—' : kwh(x.iexUsedKwh)}</td>
                  <td className="num">{noMeter ? '—' : kwh(x.solarUsedKwh)}</td>
                  <td className="num">{noMeter ? '—' : kwh(x.gridKwh)}</td>
                  <td className={'num' + (!noMeter && x.excessIexKwh > EPS ? ' ecv-excess-cell' : '')}>{noMeter ? '—' : kwh(x.excessIexKwh)}</td>
                  <td className={'num' + (!noMeter && x.excessIexKwh > EPS ? ' ecv-excess-cell' : '')}>{!noMeter && x.excessIexKwh > EPS && iexRate != null ? rs(x.excessIexKwh * iexRate) : '—'}</td>
                  <td className={'num' + (!noMeter && x.excessSolarKwh > EPS ? ' ecv-excess-cell' : '')}>{noMeter ? '—' : kwh(x.excessSolarKwh)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">Total</th>
                <td className="num">{kwh(t.iexKwh)}</td><td className="num">{kwh(t.solarKwh)}</td>
                <td className="num">{noMeter ? '—' : kwh(t.demandKwh)}</td>
                <td className="num">{noMeter ? '—' : kwh(t.iexUsedKwh)}</td><td className="num">{noMeter ? '—' : kwh(t.solarUsedKwh)}</td>
                <td className="num">{noMeter ? '—' : kwh(t.gridKwh)}</td>
                <td className={'num' + (hasExcessIex ? ' ecv-excess-cell' : '')}>{noMeter ? '—' : kwh(t.excessIexKwh)}</td>
                <td className={'num' + (hasExcessIex ? ' ecv-excess-cell' : '')}>{excessIexRs != null ? rs(excessIexRs) : '—'}</td>
                <td className={'num' + (!noMeter && t.excessSolarKwh > EPS ? ' ecv-excess-cell' : '')}>{noMeter ? '—' : kwh(t.excessSolarKwh)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </Card>

      <Card title="By UPSLDC time period" sub={`${oa} energy account · periods in one ToD window net against each other · PF ${pf}`}>
        <div className="ecv-table-wrap">
          <table className="ecv-table ecv-sx-table">
            <thead>
              <tr>
                <th>Period</th>
                <th className="num">IEX (A)<small>MWh</small></th><th className="num">Solar (B)<small>MWh</small></th><th className="num">OA units (C)<small>MWh</small></th>
                <th className="num"><span className="ecv-th-info">Losses
                  <InfoTip label="How the losses are worked out"><Mono>STU = C × {STU}<br />Wheeling = (C − STU) × {WHEEL}</Mono></InfoTip></span><small>kWh</small></th>
                <th className="num"><span className="ecv-th-info">Settled
                  <InfoTip label="How settled units are worked out"><Mono>C × {keepFactor(STU_LOSS)} × {keepFactor(WHEELING_LOSS)} × 1000</Mono></InfoTip></span><small>kWh</small></th>
                <th className="num"><span className="ecv-th-info">Base
                  <InfoTip label="How base kVAh is worked out"><Mono>Base = settled ÷ PF<br />PF = {pf} ({oa})</Mono></InfoTip></span><small>kVAh</small></th>
                <th className="num"><span className="ecv-th-info">Consumed
                  <InfoTip label="Where consumption comes from"><span className="ecv-info__note">The plant meter’s kWh in the period’s 15-minute blocks, summed over {use}: the same readings as the Energy page.</span></InfoTip></span><small>kWh</small></th>
                <th className="num"><span className="ecv-th-info">Difference
                  <InfoTip label="Why periods show a difference, not grid"><Mono>Settled − consumption (negative: short)</Mono>
                    <span className="ecv-info__note">The bill nets the periods within each ToD window, so a period’s surplus covers another period’s shortfall in the same window. Grid and excess are settled per window, above.</span></InfoTip></span><small>kWh</small></th>
              </tr>
            </thead>
            <tbody>
              {s.periods.map((p) => (
                <tr key={p.label}>
                  <th scope="row" className="nowrap">{periodLabel(p.label)}{p.tod && !sameHours(periodLabel(p.label), p.tod) ? <small>settles in {p.tod}</small> : null}</th>
                  <td className="num">{mwh(p.aMwh)}</td>
                  <td className="num">{mwh(p.bMwh)}</td>
                  <td className="num">{mwh(p.cMwh)}</td>
                  <td className="num">{kwh(p.lossKwh)}</td>
                  <td className="num">{kwh(p.settledKwh)}</td>
                  <td className="num">{kwh(p.baseKvah)}</td>
                  <td className="num">{noMeter ? '—' : kwh(p.demandKwh)}</td>
                  <td className={'num' + (!noMeter && p.netKwh > EPS ? ' ecv-excess-cell' : '')}>{noMeter ? '—' : signed(p.netKwh)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">Total</th>
                <td className="num">{mwh(t.aMwh)}</td><td className="num">{mwh(t.bMwh)}</td><td className="num">{mwh(t.cMwh)}</td>
                <td className="num">{kwh(t.lossKwh)}</td><td className="num">{kwh(t.settledKwh)}</td><td className="num">{kwh(t.baseKvah)}</td>
                <td className="num">{noMeter ? '—' : kwh(t.demandKwh)}</td><td className="num">{noMeter ? '—' : signed(t.settledKwh - t.demandKwh)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </Card>

      <Suspense fallback={<HistoryLoading plant={sel.plant.name} />}>
        <HistorySection userId={user.id} plantId={sel.plant.plant_id} plant={sel.plant.name} billHref={billHref} current={bm.bill} exportHref={exportHref} />
      </Suspense>
      </div>
    </Shell>
  );
}

/** "05:00 – 11:00" and "05:00–11:00" are the same hours. */
const sameHours = (a: string, b: string) => a.replace(/\s/g, '') === b.replace(/\s/g, '');

/** A UPSLDC slot's periods as one window when they run on (05:00 – 11:00, 11:00 – 17:00 → 05:00 – 17:00). */
function slotWindow(periods: string[]): string {
  const parts = periods.map(periodLabel).map((l) => l.split(' – '));
  if (!parts.length || parts.some((p) => p.length !== 2)) return periods.map(periodLabel).join(', ');
  const runsOn = parts.every((p, i) => i === 0 || parts[i - 1]![1] === p[0]);
  return runsOn ? `${parts[0]![0]} – ${parts[parts.length - 1]![1]}` : periods.map(periodLabel).join(', ');
}

function SxStep({ icon, kicker, month, note }: { icon: 'exchange' | 'bolt' | 'receipt'; kicker: string; month: string; note: string }) {
  return (
    <div className="ecv-sx-step">
      <span className="ecv-sx-step__icon" aria-hidden="true"><Icon name={icon} size={18} /></span>
      <div><div className="eg-overline">{kicker}</div><b>{month}</b><span>{note}</span></div>
    </div>
  );
}

function SxLoss({ label, value, note }: { label: string; value: string; note: string }) {
  return <div className="ecv-sx-loss"><span>{label}</span><b>{value}<small>MWh</small></b><span>{note}</span></div>;
}

function SxLegend({ metered }: { metered: boolean }) {
  const items: [string, string][] = [['iex', 'IEX used'], ['solar', 'Solar used'], ['grid', 'Grid'], ['xiex', 'Excess IEX'], ['xsolar', 'Excess solar']];
  return (
    <div className="ecv-sx-legend">
      {items.map(([k, l]) => <span key={k}><i className={`ecv-sx-seg--${k}`} />{l}</span>)}
      {metered ? <span><i className="ecv-sx-legend__mark" />Consumed</span> : null}
    </div>
  );
}

/** One ToD window: consumed against settled, a bar of IEX used, solar used, grid and excess (hatched), scaled to the
 *  window's own larger figure, with a mark where consumption ends; then the figures. */
function SlotCard({ f, name, hours, window, noMeter, iexRate }: {
  f: SettlementFigures; name: string; hours: number; window: string; noMeter: boolean; iexRate: number | null;
}) {
  const whole = Math.max(f.demandKwh, f.settledKwh, 1);
  const pct = (v: number) => `${((v / whole) * 100).toFixed(2)}%`;
  const mark = (f.demandKwh / whole) * 100;
  const status = noMeter ? null
    : f.gridKwh > EPS ? <Chip>Short · {kwh(f.gridKwh)} to grid</Chip>
    : f.excessKwh > EPS ? <Chip tone="warning">Excess · {kwh(f.excessKwh)}</Chip>
    : <Chip tone="accent">Fully used</Chip>;
  const segs: [string, number][] = noMeter
    ? [['iex', f.iexKwh], ['solar', f.solarKwh]]
    : [['iex', f.iexUsedKwh], ['solar', f.solarUsedKwh], ['grid', f.gridKwh], ['xiex', f.excessIexKwh], ['xsolar', f.excessSolarKwh]];
  const row = (k: string, v: string, warn = false) => <div className={warn ? 'is-warn' : undefined}><dt>{k}</dt><dd>{v}</dd></div>;
  return (
    <article className="ecv-sx-slot">
      <div className="ecv-sx-slot__head">
        <div><h3>{name}</h3><span>{hours} h · {window}</span></div>
        {status}
      </div>
      <div className="ecv-sx-slot__figs">
        <div><span>Consumed</span><b>{noMeter ? '—' : kwh(f.demandKwh)}<small>kWh</small></b></div>
        <div><span>Settled</span><b>{kwh(f.settledKwh)}<small>kWh</small></b></div>
      </div>
      <div className="ecv-sx-bar" role="img"
        aria-label={noMeter ? `${name}: settled ${kwh(f.settledKwh)} kWh` : `${name}: consumed ${kwh(f.demandKwh)} kWh; IEX used ${kwh(f.iexUsedKwh)}, solar used ${kwh(f.solarUsedKwh)}, grid ${kwh(f.gridKwh)}, excess IEX ${kwh(f.excessIexKwh)}, excess solar ${kwh(f.excessSolarKwh)}`}>
        {!noMeter ? <span className="ecv-sx-bar__label" style={{ left: `${mark}%`, transform: `translateX(${mark > 85 ? '-100%' : mark < 15 ? '0' : '-50%'})` }}>consumed</span> : null}
        <div className="ecv-sx-bar__track">
          {segs.filter(([, v]) => v > EPS).map(([k, v]) => <span key={k} className={`ecv-sx-seg--${k}`} style={{ width: pct(v) }} />)}
        </div>
        {!noMeter ? <span className="ecv-sx-bar__mark" style={{ left: `${mark}%` }} /> : null}
      </div>
      <dl className="ecv-sx-slot__rows">
        {row('IEX used', noMeter ? '—' : kwh(f.iexUsedKwh))}
        {row('Solar used', noMeter ? '—' : kwh(f.solarUsedKwh))}
        {row('Grid', noMeter ? '—' : kwh(f.gridKwh))}
        {row('Excess IEX', noMeter ? '—' : `${kwh(f.excessIexKwh)}${f.excessIexKwh > EPS && iexRate != null ? ` · ${rs(f.excessIexKwh * iexRate)}` : ''}`, !noMeter && f.excessIexKwh > EPS)}
        {row('Excess solar', noMeter ? '—' : kwh(f.excessSolarKwh), !noMeter && f.excessSolarKwh > EPS)}
      </dl>
    </article>
  );
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayMon = (d: string) => `${Number(d.slice(8, 10))} ${MON[Number(d.slice(5, 7)) - 1]}`;

/** Every bill of the plant with a UPSLDC account, newest first: which ones settle more than was consumed. */
/**
 * The consumption month's metered energy by the bill's ToD windows, netted over the month as the bill settles a window:
 * IEX first, then solar, banking as drawn; grid is what's left (lib/settled.ts netMeteredSlot). Month to date shows
 * the same readings 15 minutes at a time, where midday surplus solar sits beside evening grid; here that surplus
 * covers the grid. Loaded in its own read so the rest of the page shows first.
 */
async function ConsumptionTod({ userId, plantId, plant, month, today, oa, windows, windowsOf, mtdHref }: {
  userId: number; plantId: number; plant: string; month: string; today: string; oa: string;
  windows: { slot: string; name: string | null; blocks: number[] }[]; windowsOf: string; mtdHref: string;
}) {
  const from = `${month}-01`;
  if (from > today) return null;
  const end = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const to = end > today ? today : end;
  const data = await withUser(userId, (q) => loadHistory(q, plantId, { from, to, preset: 'mtd', clamped: false, month }, { detail: true }));
  const range = formatRange(from, to);
  const days = data.totals.daysWithData;
  const slotByBlock = new Array<string | null>(96).fill(null);
  for (const w of windows) for (const b of w.blocks) slotByBlock[b - 1] = w.slot;

  // the month's meter readings per window (each block as Month to date allocates it), then netted per window
  type Sum = { demand: number; iex: number; solar: number; bank: number; grid: number; gridRs: number; gridPriced: number };
  const sums = new Map<string, Sum>();
  for (const b of data.blocks ?? []) {
    const k = b.block >= 1 && b.block <= 96 ? slotByBlock[b.block - 1] : null;
    if (!k) continue;
    const t = sums.get(k) ?? { demand: 0, iex: 0, solar: 0, bank: 0, grid: 0, gridRs: 0, gridPriced: 0 };
    t.demand += b.demandKwh; t.iex += b.iexKwh; t.solar += b.solarKwh; t.bank += b.bankKwh; t.grid += b.gridKwh;
    if (b.gridRate != null && b.gridKwh > 0) { t.gridRs += b.gridKwh * b.gridRate; t.gridPriced += b.gridKwh; }
    sums.set(k, t);
  }
  const slots: NettedSlotProps[] = windows.filter((w) => sums.has(w.slot)).map(({ slot: k, name }) => {
    const t = sums.get(k)!;
    const bars = blockRuns(slotByBlock, k);
    return {
      slot: k, name: name ?? (k === 'other' ? 'No ToD window' : k), window: blockWindows(slotByBlock, k), bars,
      hours: bars.reduce((h, [a, b]) => h + (b - a) / 4, 0),
      n: netMeteredSlot({ demandKwh: t.demand, iexKwh: t.iex, solarKwh: t.solar, bankKwh: t.bank, blockGridKwh: t.grid }),
      gridRate: t.gridPriced > 0 ? t.gridRs / t.gridPriced : null,
    };
  });
  const offset = slots.reduce((a, x) => a + x.n.offsetKwh, 0);
  const hasBank = slots.some((x) => x.n.bankKwh > 0.5);
  return (
    <Card title={`ToD consumption, ${monthLabel(month)}`}
      sub={`${plant} · ${range} · metered, netted over the month in ${windowsOf}: IEX first, then solar; grid is what’s left`}
      actions={<a className="eg-btn eg-btn--sm" href={mtdHref}>15-minute view<Icon name="arrow-right" size={14} /></a>}>
      {slots.length && days ? <>
        <div className="ecv-nx-legend">
          <span><i className="eg-swatch ecv-nx-sw--iex" />Power exchange used</span>
          <span><i className="eg-swatch ecv-nx-sw--solar" />Solar used</span>
          {hasBank ? <span><i className="eg-swatch ecv-nx-sw--bank" />Banking</span> : null}
          <span><i className="eg-swatch ecv-nx-sw--grid" />Grid</span>
          {slots.some((x) => x.n.excessIexKwh > 0.5) ? <span><i className="eg-swatch ecv-nx-sw--xiex" />Excess IEX</span> : null}
          {slots.some((x) => x.n.excessSolarKwh > 0.5) ? <span><i className="eg-swatch ecv-nx-sw--xsolar" />Excess solar</span> : null}
          <span><i className="eg-swatch eg-swatch--line" />Consumed</span>
        </div>
        <NettedTodChart slots={slots} days={days} />
        <p className="eg-card__sub ecv-footnote">
          Bar width is the window’s hours; height is average kW over {days} day{days === 1 ? '' : 's'}; the label above each bar is the window’s consumption.
          Solar generated beyond demand at one time of day covers grid drawn at another in the same window
          {offset > 0.5 ? ` (${inr(offset / 1000, 1)} MWh this month)` : ''}, so only solar beyond the whole window’s consumption is excess.
          These are {monthLabel(month)}’s own metered IEX and solar; the cards above settle {oa}’s UPSLDC units.
        </p>
      </> : <p className="eg-muted">No meter data for {monthLabel(month)} yet.</p>}
    </Card>
  );
}

/** The slot's runs of blocks as [start, end) indexes (0–96), e.g. Peak 19–03 → [[0, 12], [76, 96]]. */
function blockRuns(slotByBlock: (string | null)[], slot: string): [number, number][] {
  const runs: [number, number][] = [];
  for (let i = 0; i < 96; i++) {
    if (slotByBlock[i] !== slot) continue;
    const last = runs[runs.length - 1];
    if (last && last[1] === i) last[1] = i + 1; else runs.push([i, i + 1]);
  }
  return runs;
}

/** The slot's time windows from its blocks, e.g. "19:00–03:00" (a window running past midnight is joined up). */
function blockWindows(slotByBlock: (string | null)[], slot: string): string {
  const t = (i: number) => `${String(Math.floor(i / 4)).padStart(2, '0')}:${String((i % 4) * 15).padStart(2, '0')}`;
  const runs = blockRuns(slotByBlock, slot);
  if (runs.length > 1 && runs[0]![0] === 0 && runs[runs.length - 1]![1] === 96) {
    const first = runs.shift()!;
    runs[runs.length - 1]![1] = 96 + first[1];
  }
  return runs.map(([a, b]) => `${t(a)}–${t(b % 96)}`).join(', ');
}

function ConsumptionTodLoading({ use }: { use: string }) {
  return (
    <Card title={`ToD consumption, ${use}`} sub="Loading the month’s energy by ToD period…">
      <div className="ecv-sx-loading" aria-busy="true" aria-label="Loading ToD consumption"><span /><span /><span /></div>
    </Card>
  );
}

/** The "Bills with excess" card, loaded in its own read so the rest of the page shows first. */
async function HistorySection({ userId, plantId, plant, billHref, current, exportHref, wrap }: {
  userId: number; plantId: number; plant: string; billHref: (b: string) => string; current: string; exportHref: string | null;
  wrap?: (card: ReactNode) => ReactNode;
}) {
  const bills = await withUser(userId, (q) => loadExcessHistory(q, plantId));
  if (!bills.length) return wrap ? null : <HistoryLoading plant={plant} empty />;
  const card = <ExcessHistory bills={bills} plant={plant} billHref={billHref} current={current} exportHref={exportHref} />;
  return wrap ? wrap(card) : card;
}

function HistoryLoading({ plant, empty }: { plant: string; empty?: boolean }) {
  return (
    <Card title="Bills with excess" sub={empty ? `${plant} · no bills with a UPSLDC energy account yet` : `${plant} · loading every bill…`}>
      {empty ? null : <div className="ecv-sx-loading" aria-busy="true" aria-label="Loading bills"><span /><span /><span /></div>}
    </Card>
  );
}

function ExcessHistory({ bills, plant, billHref, current, exportHref }: {
  bills: ExcessBill[]; plant: string; billHref: (b: string) => string; current: string; exportHref: string | null;
}) {
  const withExcess = bills.filter((b) => b.excessKwh > EPS);
  const withIex = bills.filter((b) => b.excessIexKwh > EPS);
  const sub = withExcess.length
    ? `${plant} · ${withExcess.length} of ${bills.length} bill${bills.length === 1 ? '' : 's'} settle more than the plant meter shows was consumed in a ToD window${withIex.length ? `; ${withIex.length} with excess IEX` : ', all of it solar'}`
    : `${plant} · none of ${bills.length} bill${bills.length === 1 ? '' : 's'} settles more than the plant meter shows was consumed`;
  return (
    <Card title="Bills with excess" sub={sub}
      actions={exportHref ? <a className="eg-btn eg-btn--sm ecv-sx-download" download href={exportHref} title="The Excel workbook includes a Bills with excess sheet">
        <Icon name="download" size={14} />Excel</a> : null}>
      <div className="ecv-table-wrap">
        <table className="ecv-table ecv-sx-table ecv-excess-list">
          <thead>
            <tr>
              <th>Bill</th><th>OA month</th><th className="num">Consumed<small>kWh</small></th><th className="num">Settled<small>kWh</small></th>
              <th className="num">Excess IEX<small>kWh · ₹</small></th><th className="num">Excess solar<small>kWh</small></th><th>Status</th>
            </tr>
          </thead>
          <tbody>
            {bills.map((b) => {
              const status = !b.daysWithData ? 'No meter data'
                : b.partial ? `Provisional · to ${b.daysTo ? dayMon(b.daysTo) : '—'}` : 'Final';
              const iex = b.excessIexKwh > EPS;
              const solar = b.excessSolarKwh > EPS;
              return (
                <tr key={b.bill} aria-current={b.bill === current ? 'true' : undefined}>
                  <th scope="row" className="nowrap"><a className="ecv-link" href={billHref(b.bill)}>{monthLabel(b.bill)}</a>
                    {b.bill === current ? <> <Chip>Showing</Chip></> : null}
                    {b.slots.length ? <small>{slotList(b.slots)}</small> : null}</th>
                  <td className="nowrap">{monthLabel(b.oaMonth)}</td>
                  <td className="num">{b.daysWithData ? kwh(b.consumptionKwh) : '—'}</td>
                  <td className="num">{kwh(b.settledKwh)}</td>
                  <td className={'num' + (iex ? ' ecv-excess-cell' : '')}>{iex ? `${kwh(b.excessIexKwh)}${b.excessIexRs != null ? ` · ${rs(b.excessIexRs)}` : ''}` : '—'}</td>
                  <td className={'num' + (solar ? ' ecv-excess-cell' : '')}>{solar ? kwh(b.excessSolarKwh) : '—'}</td>
                  <td className="nowrap">{!b.daysWithData ? <span className="ecv-muted">{status}</span>
                    : <Chip tone={b.partial ? 'warning' : 'accent'}>{status}</Chip>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
