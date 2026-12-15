import { Suspense } from 'react';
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
import {
  bucketMonths, loadExcessHistory, loadOaBuckets, loadSettlement, type ExcessBill, type OaBucketsData,
} from '@/lib/queries/settlement';
import { MAX_RANGE_DAYS, dataRange, parsePlantIds } from '@/lib/queries/plant-days';
import { MAX_BLOCK_MONTHS, billMonths } from '@/lib/queries/plant-tod';
import { PlantPicker } from '@/components/widgets/overview/PlantPicker';
import { OaBuckets } from '@/components/widgets/overview/OaBuckets';
import { PlantData, PlantDataLoading } from './PlantData';
import { billSavings } from '@/lib/realised-bill';
import { addMonths, billFor, billOfTrade, monthLabel } from '@/lib/bill-month';
import { currentBlock, istToday } from '@/lib/time';
import { inr, rupeeParts, rupees } from '@/lib/format';
import { href, one, type SP } from '@/lib/page-params';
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
const SLOT: Record<string, string> = { 'off-peak': 'Off-peak', normal: 'Normal', peak: 'Peak', other: 'No ToD window' };
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const EPS = 0.5;

/**
 * Overview: the client's home. One plant at a glance: the latest realised savings (the folder), this month's bill
 * so far (consumption, OA used, grid, excess IEX), the bill so far by ToD slot, what needs attention, and the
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
  // the OA buckets' consumption month (?ob=YYYY-MM): this month unless a past one is picked
  const obAsked = one(sp.ob);
  const ob = obAsked && MONTH.test(obAsked) && obAsked < current ? obAsked : current;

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
    // OA buckets: this month's (from the settlement already read; also feeds the tiles) and the picked month's
    const [nowBuckets, months] = canEnergy && now ? await Promise.all([
      loadOaBuckets(q, plantId, current, { account: now.account, demandByBlock: now.demandByBlock,
        withData: now.days.withData, lastDay: now.days.withData ? now.days.to : null }),
      bucketMonths(q, plantId),
    ]) : [null, canEnergy ? await bucketMonths(q, plantId) : []];
    const picked: OaBucketsData | null = ob === current ? nowBuckets : canEnergy ? await loadOaBuckets(q, plantId, ob) : null;
    const iexRate = now?.iex?.rate ?? null;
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
    return { scope, sel, lag, dataTo, latestAccount, now, saved, nowBuckets, months, picked, iexRate } as const;
  });

  if (!view.sel) {
    return (
      <Shell user={user} page="overview" liveBlock={currentBlock()} syncLag={view.lag} themeMode="light">
        <Empty title="No plants are assigned to your account yet" icon="factory">Ask your Joulewise contact to map your plants.</Empty>
      </Shell>
    );
  }
  const { sel, now, saved, dataTo, nowBuckets, months, picked, iexRate } = view;
  // started now, awaited by the two cards that need it, each inside its own Suspense
  const history: Promise<ExcessBill[]> = canEnergy
    ? withUser(user.id, (q) => loadExcessHistory(q, sel.plant.plant_id)) : Promise.resolve([]);
  const base = { client: sel.client.client_id, plant: sel.plant.plant_id };
  const billLabel = monthLabel(current);
  // ---- plant data: the picked plants (default: this one) and dates (default: this month so far)
  const asked = parsePlantIds(sp.dp).filter((id) => view.scope.plants.some((p) => p.plant_id === id));
  const dataPlants = asked.length ? asked : [sel.plant.plant_id];
  const range = dataRange(sp.dfrom, sp.dto, today);
  const exportHref = href('/api/export/plant-data', { plants: dataPlants.join(','), from: range.from, to: range.to });
  const exportBills = billMonths(range.from, range.to);
  const blocksFit = dataPlants.length * exportBills.length <= MAX_BLOCK_MONTHS;
  const exportSpan = exportBills.length === 1 ? `the ${monthLabel(exportBills[0]!)} bill` : `the ${monthLabel(exportBills[0]!)} to ${monthLabel(exportBills[exportBills.length - 1]!)} bills`;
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
  // OA used, grid and excess as the bill nets them: per DISCOM ToD window (the buckets), IEX first, so the tiles tie
  // to the bucket card: consumption − OA used = grid, and OA delivered − OA used = what the buckets still hold
  const bt = nowBuckets?.total;
  const iexUsedKwh = bt?.iexUsedKwh ?? t?.iexUsedKwh ?? 0;
  const solarUsedKwh = bt?.solarUsedKwh ?? t?.solarUsedKwh ?? 0;
  const oaUsedKwh = iexUsedKwh + solarUsedKwh;
  const gridKwh = bt?.gridKwh ?? t?.gridKwh ?? 0;
  const excessIexKwh = bt?.iexLeftKwh ?? t?.excessIexKwh ?? 0;
  const excessSolarKwh = bt?.solarLeftKwh ?? t?.excessSolarKwh ?? 0;
  const excessIexRs = iexRate != null ? excessIexKwh * iexRate : null;

  // ---- what needs attention
  const items: Item[] = [];          // this month's: before the past bills' items
  const later: Item[] = [];          // data and account notices: after them
  if (t && !noMeter && excessIexKwh > EPS) {
    items.push({ tone: 'warning', icon: 'exchange', title: `Excess IEX on the ${billLabel} bill so far`,
      body: `${kwh(excessIexKwh)} kWh${excessIexRs != null ? ` (${rupees(excessIexRs)})` : ''} settled beyond consumption. Provisional until the month ends.`,
      href: settleHref(), cta: 'See by ToD window' });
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
            <StatTile series="iex" label={noMeter ? 'OA delivered' : 'OA used so far'} icon="exchange"
              date={!now || !t ? `${monthLabel(lastOa)} OA` : noMeter ? `${monthLabel(now.oaMonth)} IEX and solar`
                : `of ${mwh(t.settledKwh)} MWh delivered for ${monthLabel(now.oaMonth)}`}
              value={t ? mwh(noMeter ? t.settledKwh : oaUsedKwh) : '—'} unit="MWh"
              foot={t ? `IEX ${mwh(noMeter ? t.iexKwh : iexUsedKwh)} · solar ${mwh(noMeter ? t.solarKwh : solarUsedKwh)}` : 'Account not loaded yet'} />
            <StatTile series="grid" label="Grid after settlement" icon="tower" date="Drawn from the DISCOM"
              value={t && !noMeter ? mwh(gridKwh) : '—'} unit="MWh" />
            <StatTile series="iex" label="Excess IEX" icon="bell" date="Settled beyond consumption"
              value={t && !noMeter ? mwh(excessIexKwh) : '—'} unit="MWh"
              foot={excessIexRs != null && excessIexKwh > EPS ? rupees(excessIexRs) : t && !noMeter && excessSolarKwh > EPS ? `Excess solar ${mwh(excessSolarKwh)} MWh` : undefined}
              footChip={now?.days.partial ? <Chip tone="warning">Provisional</Chip> : undefined} />
          </div>
        ) : null}
      </div>

      <div className="ecv-ov-row ecv-ov-row--stack">
        {canEnergy ? (
          <section id="oa-buckets" className="ecv-pd-anchor">
            <Card title={`${monthLabel(ob)} consumption: ${monthLabel(addMonths(ob, -1))} OA energy used`}
              sub={picked
                ? <>Each bucket stores its ToD window’s IEX and solar; the pipes fill that window’s consumption, IEX first, and the grid covers the rest · {picked.source === 'bill'
                  ? `from DISCOM bill${picked.bill?.no ? ` ${picked.bill.no}` : ''}`
                  : 'plant meter'}{picked.days.partial
                  ? <> · <Chip tone="warning">Provisional{picked.days.to ? ` · to ${dayMon(picked.days.to)}` : ''}</Chip></> : null}</>
                : `Waiting for ${monthLabel(addMonths(ob, -1))}’s UPSLDC account`}
              actions={<>
                {months.length > 1 ? (
                  <form className="ecv-ov-bk__pick" method="get" action="/#oa-buckets">
                    <input type="hidden" name="client" value={sel.client.client_id} />
                    <input type="hidden" name="plant" value={sel.plant.plant_id} />
                    <select className="ecv-monthsel" name="ob" defaultValue={ob} aria-label="Consumption month">
                      {(months.includes(ob) ? months : [ob, ...months]).map((m) => <option key={m} value={m}>{monthLabel(m)}{m === current ? ' (so far)' : ''}</option>)}
                    </select>
                    <button type="submit" className="eg-btn eg-btn--sm">Show</button>
                  </form>
                ) : null}
                <Link className="eg-btn eg-btn--sm" href={settleHref(ob)}>ToD settlement<Icon name="arrow-right" size={14} /></Link>
              </>}>
              {picked && picked.buckets.length
                ? <OaBuckets buckets={picked.buckets} total={picked.total} partial={picked.days.partial} source={picked.source} oaLabel={monthLabel(picked.oaMonth)} monthText={monthLabel(ob)} />
                : <p className="eg-muted">Nothing to show yet.</p>}
            </Card>
          </section>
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
            sub="Pick plants and dates. Consumption is metered; IEX and solar are the OA month’s settled units spread evenly over the bill month’s days; grid after settlement and excess are the netting in the bill’s ToD windows shared over the days, so whole months add up to the bill.">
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
            <div className="ecv-pd__dl" role="group" aria-label="Download Excel">
              <div className="ecv-pd__dl-btns">
                <a className="eg-btn eg-btn--sm eg-btn--primary" href={exportHref} download><Icon name="download" size={14} />Download Excel</a>
              </div>
              <small className="eg-muted">One workbook{dataPlants.length > 1 ? ': a summary of all plants, then each plant’s own sheets' : ''} for ToD settlement{blocksFit ? ', daily figures and 15-minute blocks' : ' and daily figures'}. ToD settlement{blocksFit ? ' and 15-minute blocks cover' : ' covers'} {exportSpan} in full, with {exportBills.length === 1 ? `${monthLabel(addMonths(exportBills[0]!, -1))} as the OA month` : 'the month before each as its OA month'}; daily covers the dates above. OA power is settled by ToD window only{blocksFit ? '; the 15-minute sheets show IEX, solar and consumption as recorded' : ''}.{blocksFit ? null : <b> 15-minute sheets are left out of a selection this large ({dataPlants.length} plants × {exportBills.length} bills). To include them, pick fewer plants or a shorter range, up to {MAX_BLOCK_MONTHS} plants × bills.</b>}</small>
            </div>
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
