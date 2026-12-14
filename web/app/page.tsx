import { Suspense, type CSSProperties } from 'react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { requireUser } from '@/lib/auth';
import { withUser } from '@/lib/db';
import { rememberedScope } from '@/lib/remembered';
import { loadScope, resolveSelection } from '@/lib/queries/scope';
import { syncLagMinutes } from '@/lib/queries/sync';
import { lastReading } from '@/lib/queries/plant-load';
import { latestEnergyAccountMonth, loadEnergyAccount } from '@/lib/queries/upsldc';
import { loadRealisedInputs } from '@/lib/queries/realised';
import { loadExcessHistory, loadSettlement, type ExcessBill } from '@/lib/queries/settlement';
import { MAX_RANGE_DAYS, dataRange, parsePlantIds } from '@/lib/queries/plant-days';
import { PlantPicker } from '@/components/widgets/overview/PlantPicker';
import { PlantData, PlantDataLoading } from './PlantData';
import { billSavings } from '@/lib/realised-bill';
import { addMonths, billFor, billOfTrade, monthLabel } from '@/lib/bill-month';
import { currentBlock, istToday } from '@/lib/time';
import { inr, rupeeParts, rupees } from '@/lib/format';
import { href, type SP } from '@/lib/page-params';
import { Shell } from '@/components/shell/Shell';
import { ScopeBar } from '@/components/shell/ScopeBar';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { Empty } from '@/components/ui/Empty';
import { Folder, Sheet } from '@/components/ui/Folder';
import { Icon, type IconName } from '@/components/ui/Icon';
import { StatTile } from '@/components/ui/StatTile';
import { Track } from '@/components/ui/Track';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Overview' };

const MON3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayMon = (d: string) => `${Number(d.slice(8, 10))} ${MON3[Number(d.slice(5, 7)) - 1]}`;
const mwh = (kwh: number) => inr(kwh / 1000, 2);
const kwh = (v: number) => inr(Math.round(v));
const SLOT: Record<string, string> = { 'off-peak': 'Off-peak', normal: 'Normal', peak: 'Peak', other: 'No ToD slot' };
const EPS = 0.5;

/**
 * Overview: the client's home. One plant at a glance: the latest realised savings (the folder), this month's bill
 * so far (consumption, OA settled, grid, excess IEX), the bill so far by ToD slot, what needs attention, and the
 * recent bills. Every figure links to the page that works it out.
 */
export default async function OverviewPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireUser();
  const canEnergy = user.permissions.has('view_today');
  const canSavings = user.permissions.has('view_savings');
  if (!canEnergy && !canSavings) {
    redirect(user.permissions.has('view_billing') ? '/billing' : user.permissions.has('view_iex') ? '/market/prices' : '/account');
  }
  const sp = await searchParams;
  const today = istToday();
  const current = today.slice(0, 7);

  const view = await withUser(user.id, async (q) => {
    const scope = await loadScope(q);
    const sel = resolveSelection(scope, { client: sp.client, plant: sp.plant }, await rememberedScope());
    const lag = await syncLagMinutes(q);
    if (!sel) return { scope, sel: null, lag } as const;
    const plantId = sel.plant.plant_id;
    // the bills history streams in after the page (see below), in its own read
    const [dataTo, latestAccount, now] = await Promise.all([
      lastReading(q, plantId),
      latestEnergyAccountMonth(q, plantId),
      canEnergy ? loadSettlement(q, plantId, billFor('realised', current, today)) : Promise.resolve(null),
    ]);
    // the latest bill with a UPSLDC account, priced as the Savings page prices it
    let saved = null;
    if (canSavings && latestAccount) {
      const bill = billOfTrade(`${latestAccount}-01`);
      if (bill <= current) {
        const [y, m] = latestAccount.split('-').map(Number) as [number, number];
        const account = await loadEnergyAccount(q, plantId, y, m);
        if (account.length) {
          const inputs = await loadRealisedInputs(q, plantId, latestAccount, bill);
          saved = { bill, oa: latestAccount, sv: billSavings(account, inputs) };
        }
      }
    }
    return { scope, sel, lag, dataTo, latestAccount, now, saved } as const;
  });

  if (!view.sel) {
    return (
      <Shell user={user} page="overview" liveBlock={currentBlock()} syncLag={view.lag} themeMode="light">
        <Empty title="No plants are assigned to your account yet" icon="factory">Ask your Joulewise contact to map your plants.</Empty>
      </Shell>
    );
  }
  const { sel, now, saved, dataTo } = view;
  // started now, awaited by the two cards that need it, each inside its own Suspense
  const history: Promise<ExcessBill[]> = canEnergy
    ? withUser(user.id, (q) => loadExcessHistory(q, sel.plant.plant_id)) : Promise.resolve([]);
  const base = { client: sel.client.client_id, plant: sel.plant.plant_id };
  const billLabel = monthLabel(current);
  // ---- plant data: the picked plants (default: this one) and dates (default: this month so far)
  const asked = parsePlantIds(sp.dp).filter((id) => view.scope.plants.some((p) => p.plant_id === id));
  const dataPlants = asked.length ? asked : [sel.plant.plant_id];
  const range = dataRange(sp.dfrom, sp.dto, today);
  const csvHref = href('/api/export/plant-data', { plants: dataPlants.join(','), from: range.from, to: range.to });
  const pickerPlants = view.scope.plants.map((p) => ({
    id: p.plant_id, name: p.name ?? `Plant ${p.plant_id}`, clientId: p.client_id!,
    client: view.scope.clients.find((c) => c.client_id === p.client_id)?.name ?? '',
  }));
  const settleHref = (b?: string) => href('/energy', { ...base, view: 'settlement', bill: b && b !== current ? b : null });
  const savingsHref = (b?: string) => href('/savings', { ...base, bill: b ?? null });

  // ---- this month's bill so far
  const t = now?.settlement.total;
  const noMeter = !now || now.days.withData === 0;
  const daysNote = now && now.days.withData ? `to ${dayMon(now.days.to)}` : 'no meter data yet';
  const excessIexRs = t && now?.iex?.rate != null ? t.excessIexKwh * now.iex.rate : null;

  // ---- what needs attention
  const items: Item[] = [];          // this month's: before the past bills' items
  const later: Item[] = [];          // data and account notices: after them
  if (t && !noMeter && t.excessIexKwh > EPS) {
    items.push({ tone: 'warning', icon: 'exchange', title: `Excess IEX on the ${billLabel} bill so far`,
      body: `${kwh(t.excessIexKwh)} kWh${excessIexRs != null ? ` (${rupees(excessIexRs)})` : ''} settled beyond consumption. Provisional until the month ends.`,
      href: settleHref(), cta: 'See by ToD slot' });
  }
  const billItems = (bills: ExcessBill[]): Item[] => bills.filter((h) => !h.partial && h.excessIexKwh > EPS).slice(0, 2).map((b) => ({
    tone: 'warning', icon: 'receipt', title: `${monthLabel(b.bill)} bill had excess IEX`,
    body: `${kwh(b.excessIexKwh)} kWh${b.excessIexRs != null ? ` (${rupees(b.excessIexRs)})` : ''} in ${b.slots.map((s) => SLOT[s] ?? s).join(', ')}.`,
    href: settleHref(b.bill), cta: 'Open bill' }));
  const lastOa = addMonths(current, -1);
  if (canEnergy && view.latestAccount !== lastOa) {
    later.push({ tone: 'default', icon: 'clock', title: `${monthLabel(lastOa)} energy account not loaded yet`,
      body: `UPSLDC’s account for ${monthLabel(lastOa)} settles the ${billLabel} bill. Figures for it appear once Joulewise loads it.`,
      href: settleHref(), cta: 'View settlement' });
  }
  if (dataTo) {
    const age = (Date.now() - Date.parse(`${dataTo.replace(' ', 'T')}:00+05:30`)) / 3_600_000;
    if (age > 26) later.push({ tone: 'default', icon: 'gauge', title: 'Meter data is behind',
      body: `The latest reading is from ${dayMon(dataTo)}, ${dataTo.slice(11)} IST. The plant’s logger may upload once a day.`,
      href: href('/energy', base), cta: 'Open Energy' });
  }

  const scopeBar = (
    <ScopeBar scope={view.scope} client={sel.client} plant={sel.plant} denied={sel.denied}
      clientHref={(c) => href('/', { client: c.client_id })}
      plantHref={(p) => href('/', { client: sel.client.client_id, plant: p.plant_id })} />
  );

  const sv = saved?.sv;
  const money = sv?.savingsRs != null ? rupeeParts(sv.savingsRs) : null;
  const paid = sv ? sv.solarCostRs + sv.iexTotalRs : 0;
  const below = sv?.finalGridCostRs && sv.savingsRs != null ? (sv.savingsRs / sv.finalGridCostRs) * 100 : null;

  return (
    <Shell user={user} page="overview" liveBlock={currentBlock()} syncLag={view.lag} themeMode="light" dataTo={dataTo}>
      {scopeBar}

      <div className="ecv-ov-top">
        {canSavings ? (
          <Folder sheets={sv ? <Sheet kicker="MWh settled"><b>{inr(sv.settled, 2)}</b></Sheet> : undefined}>
            <div className="eg-folder__head">
              <h2 className="eg-folder__title">Realised savings</h2>
              <p className="eg-folder__sub">{saved ? `${sel.plant.name} · ${monthLabel(saved.bill)} bill` : sel.plant.name}</p>
            </div>
            {saved && sv ? (
              <div className="ecv-ov-hero">
                <div className="eg-overline ecv-on-folder-muted">Saved against the DISCOM bill</div>
                {money ? <div className="ecv-big ecv-big--money">{money.whole}<span>{money.paise}</span></div> : <div className="ecv-big">—</div>}
                <div className="ecv-ov-hero__row">
                  {below != null ? <Chip lg><Icon name="arrow-up" size={14} />{Math.abs(below).toFixed(1)}% {below >= 0 ? 'below' : 'above'} the grid cost</Chip> : null}
                  <Link className="eg-btn eg-btn--sm ecv-ov-hero__link" href={savingsHref(saved.bill)}>How it adds up<Icon name="arrow-right" size={14} /></Link>
                </div>
                {sv.finalGridCostRs ? (
                  <Track value={paid / sv.finalGridCostRs} left={`Paid ${rupees(paid)}`} leftNote="Solar and IEX"
                    right={`Grid ${rupees(sv.finalGridCostRs)}`} rightNote="What the DISCOM would have billed" />
                ) : null}
              </div>
            ) : (
              <p className="ecv-on-folder-muted ecv-ov-hero">No UPSLDC energy account has been loaded for this plant yet, so there is no realised bill to show.</p>
            )}
          </Folder>
        ) : null}

        {canEnergy ? (
          <div className="ecv-tiles ecv-ov-tiles">
            <StatTile series="demand" label="Consumption so far" icon="gauge" date={`${billLabel} · ${daysNote}`}
              value={t && !noMeter ? mwh(t.demandKwh) : '—'} unit="MWh" />
            <StatTile series="iex" label="OA settled" icon="exchange" date={now ? `${monthLabel(now.oaMonth)} IEX and solar` : `${monthLabel(lastOa)} OA`}
              value={t ? mwh(t.settledKwh) : '—'} unit="MWh"
              foot={t ? `IEX ${mwh(t.iexKwh)} · solar ${mwh(t.solarKwh)}` : 'Account not loaded yet'} />
            <StatTile series="grid" label="Grid after settlement" icon="tower" date="Drawn from the DISCOM"
              value={t && !noMeter ? mwh(t.gridKwh) : '—'} unit="MWh" />
            <StatTile series="iex" label="Excess IEX" icon="bell" date="Settled beyond consumption"
              value={t && !noMeter ? mwh(t.excessIexKwh) : '—'} unit="MWh"
              foot={excessIexRs != null ? rupees(excessIexRs) : t && !noMeter && t.excessSolarKwh > EPS ? `Excess solar ${mwh(t.excessSolarKwh)} MWh` : undefined}
              footChip={now?.days.partial ? <Chip tone="warning">Provisional</Chip> : undefined} />
          </div>
        ) : null}
      </div>

      <div className="ecv-ov-row">
        {canEnergy ? (
          <Card title={`${billLabel} bill so far, by ToD slot`}
            sub={now ? `${monthLabel(now.oaMonth)} OA power settled against ${billLabel}’s consumption · MWh` : `Waiting for ${monthLabel(lastOa)}’s UPSLDC account`}
            actions={<Link className="eg-btn eg-btn--sm" href={settleHref()}>ToD settlement<Icon name="arrow-right" size={14} /></Link>}>
            {now && !noMeter ? <SlotBars slots={now.settlement.slots} /> : <p className="eg-muted">Nothing to settle yet.</p>}
          </Card>
        ) : null}
        <Suspense fallback={<Attention items={[...items, ...later]} checking={canEnergy} />}>
          <AttentionWithBills lead={items} later={later} history={history} billItems={billItems} />
        </Suspense>
      </div>

      {canEnergy ? (
        <Suspense fallback={<Card title="Recent bills" sub={`${sel.plant.name} · loading…`}><div className="ecv-sx-loading" aria-busy="true" aria-label="Loading bills"><span /><span /><span /></div></Card>}>
          <RecentBills history={history} plant={sel.plant.name} settleHref={settleHref} />
        </Suspense>
      ) : null}

      {canEnergy ? (
        <section id="plant-data" className="ecv-pd-anchor">
          <Card title="Consumption and settlement data"
            sub="Pick plants and dates. Consumption is metered; IEX and solar are the OA month’s settled units spread evenly over the bill month’s days; grid after settlement and excess are the bill’s ToD-slot netting shared over the days, so whole months add up to the bill."
            actions={<a className="eg-btn eg-btn--sm eg-btn--primary" href={csvHref} download><Icon name="download" size={14} />Download CSV</a>}>
            <form className="ecv-pd__filters" method="get" action="/#plant-data">
              <input type="hidden" name="client" value={sel.client.client_id} />
              <input type="hidden" name="plant" value={sel.plant.plant_id} />
              <div className="ecv-pd__field"><span>Plants</span><PlantPicker plants={pickerPlants} selected={dataPlants} /></div>
              <label className="ecv-pd__field"><span>From</span>
                <input type="date" className="eg-input" name="dfrom" defaultValue={range.from} max={today} required /></label>
              <label className="ecv-pd__field"><span>To</span>
                <input type="date" className="eg-input" name="dto" defaultValue={range.to} max={today} required /></label>
              <button type="submit" className="eg-btn eg-btn--sm">Show</button>
              {range.clamped ? <small className="eg-muted">Adjusted to {MAX_RANGE_DAYS} days at most, up to today.</small> : null}
            </form>
            <Suspense key={`${dataPlants.join(',')}|${range.from}|${range.to}`} fallback={<PlantDataLoading />}>
              <PlantData userId={user.id} plantIds={dataPlants} from={range.from} to={range.to} />
            </Suspense>
          </Card>
        </section>
      ) : null}
    </Shell>
  );
}

type Item = { tone: 'warning' | 'accent' | 'default'; icon: IconName; title: string; body: string; href: string; cta: string };

function Attention({ items, checking }: { items: Item[]; checking?: boolean }) {
  const sub = items.length ? `${items.length} item${items.length === 1 ? '' : 's'}${checking ? ' · checking past bills…' : ''}` : checking ? 'Checking past bills…' : 'All clear';
  return (
    <Card title="Needs your attention" sub={sub}>
      {items.length ? (
        <ul className="ecv-ov-attn">
          {items.map((i) => (
            <li key={i.title} className={`ecv-ov-attn__item ecv-ov-attn__item--${i.tone}`}>
              <span className="ecv-ov-attn__icon" aria-hidden="true"><Icon name={i.icon} size={16} /></span>
              <div><b>{i.title}</b><p>{i.body}</p><Link className="ecv-link" href={i.href}>{i.cta}</Link></div>
            </li>
          ))}
        </ul>
      ) : checking ? null : <p className="eg-muted">Nothing needs your attention. Data is up to date and no bill has excess IEX.</p>}
    </Card>
  );
}

async function AttentionWithBills({ lead, later, history, billItems }: {
  lead: Item[]; later: Item[]; history: Promise<ExcessBill[]>; billItems: (bills: ExcessBill[]) => Item[];
}) {
  return <Attention items={[...lead, ...billItems(await history), ...later]} />;
}

async function RecentBills({ history, plant, settleHref }: { history: Promise<ExcessBill[]>; plant: string; settleHref: (b?: string) => string }) {
  const bills = await history;
  if (!bills.length) return null;
  return (
    <Card title="Recent bills" sub={`${plant} · each bill settles the previous month’s OA power · MWh`}
          actions={<Link className="eg-btn eg-btn--sm" href={settleHref()}>All bills<Icon name="arrow-right" size={14} /></Link>}>
          <div className="ecv-table-wrap">
            <table className="ecv-table">
              <thead>
                <tr><th>Bill</th><th>OA month</th><th className="num">Consumption</th><th className="num">Settled</th><th className="num">Excess IEX</th><th>Status</th></tr>
              </thead>
              <tbody>
                {bills.slice(0, 6).map((b) => (
                  <tr key={b.bill}>
                    <td className="nowrap"><Link className="ecv-link" href={settleHref(b.bill)}>{monthLabel(b.bill)}</Link></td>
                    <td className="nowrap">{monthLabel(b.oaMonth)}</td>
                    <td className="num">{b.daysWithData ? mwh(b.consumptionKwh) : '—'}</td>
                    <td className="num">{mwh(b.settledKwh)}</td>
                    <td className="num">{b.excessIexKwh > EPS ? <Chip tone="warning">{mwh(b.excessIexKwh)}{b.excessIexRs != null ? ` · ${rupees(b.excessIexRs)}` : ''}</Chip> : '—'}</td>
                    <td className="nowrap">{b.partial
                      ? <Chip tone="warning">Provisional{b.daysTo ? ` · to ${dayMon(b.daysTo)}` : ''}</Chip>
                      : <Chip tone="accent">Final</Chip>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
  );
}

/** Per ToD slot: consumption as the bar's length, split into IEX used, solar used and grid; excess beyond it hatched. */
function SlotBars({ slots }: { slots: { slot: string; demandKwh: number; iexUsedKwh: number; solarUsedKwh: number; gridKwh: number; excessKwh: number; hours: number }[] }) {
  const max = Math.max(1, ...slots.map((s) => Math.max(s.demandKwh, s.iexUsedKwh + s.solarUsedKwh + s.excessKwh)));
  const w = (v: number) => ({ '--w': `${((v / max) * 100).toFixed(2)}%` }) as CSSProperties;
  return (
    <>
      <div className="ecv-ov-bars">
        {slots.map((s) => (
          <div key={s.slot} className="ecv-ov-bar">
            <div className="ecv-ov-bar__label"><b>{SLOT[s.slot] ?? s.slot}</b><span>{s.hours} h</span></div>
            <div className="ecv-ov-bar__track" role="img"
              aria-label={`${SLOT[s.slot] ?? s.slot}: consumption ${mwh(s.demandKwh)} MWh; IEX ${mwh(s.iexUsedKwh)}, solar ${mwh(s.solarUsedKwh)}, grid ${mwh(s.gridKwh)}${s.excessKwh > EPS ? `, excess ${mwh(s.excessKwh)}` : ''}`}>
              <span className="ecv-ov-bar__seg ecv-ov-bar__seg--iex" style={w(s.iexUsedKwh)} />
              <span className="ecv-ov-bar__seg ecv-ov-bar__seg--solar" style={w(s.solarUsedKwh)} />
              <span className="ecv-ov-bar__seg ecv-ov-bar__seg--grid" style={w(s.gridKwh)} />
              {s.excessKwh > EPS ? <span className="ecv-ov-bar__seg ecv-ov-bar__seg--excess" style={w(s.excessKwh)} /> : null}
            </div>
            <div className="ecv-ov-bar__value">{mwh(s.demandKwh)}{s.excessKwh > EPS ? <small>+{mwh(s.excessKwh)} excess</small> : null}</div>
          </div>
        ))}
      </div>
      <div className="eg-legend ecv-ov-legend">
        <span><i className="eg-swatch ecv-ov-sw--iex" />IEX used</span>
        <span><i className="eg-swatch ecv-ov-sw--solar" />Solar used</span>
        <span><i className="eg-swatch ecv-ov-sw--grid" />Grid</span>
        <span><i className="eg-swatch ecv-ov-sw--excess" />Excess (settled, not consumed)</span>
      </div>
    </>
  );
}
