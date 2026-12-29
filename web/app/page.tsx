import Link from 'next/link';
import { redirect } from 'next/navigation';
import { requireUser } from '@/lib/auth';
import { withUser } from '@/lib/db';
import { rememberedMonth, rememberedScope } from '@/lib/remembered';
import { loadScope, resolveSelection } from '@/lib/queries/scope';
import { syncLagMinutes } from '@/lib/queries/sync';
import { lastReading } from '@/lib/queries/plant-load';
import { latestEnergyAccountMonth, loadEnergyAccount } from '@/lib/queries/upsldc';
import { loadRealised as loadRealisedInputs } from '@/lib/queries/settlement';
import { loadBillMonth } from '@/lib/queries/savings';
import {
  loadOaBuckets, loadSettlement, plantOaSources, type OaBucketsData,
} from '@/lib/queries/settlement';
import { OaBucketsPanel } from '@/components/widgets/overview/OaBucketsPanel';
import { GroupOverview } from '@/components/widgets/overview/GroupOverview';
import { oaCostsIn } from '@/lib/oa-buckets';
import { iexLandedByBlock } from '@/lib/queries/exchange';
import { billSavings } from '@/lib/realised-bill';
import { addMonths, billFor, billOfTrade, monthLabel } from '@/lib/bill-month';
import { isYm, monthChoices } from '@/lib/month-period';
import { currentBlock, istToday } from '@/lib/time';
import { inr, rupeeParts, rupees } from '@/lib/format';
import { href, one, type SP } from '@/lib/page-params';
import { Shell } from '@/components/shell/Shell';
import { ScopeBar } from '@/components/shell/ScopeBar';
import { MonthPicker } from '@/components/shell/MonthPicker';
import { Chip } from '@/components/ui/Chip';
import { Empty } from '@/components/ui/Empty';
import { Folder, Sheet } from '@/components/ui/Folder';
import { MonthChain, billChainSteps } from '@/components/widgets/savings/MonthChain';
import { Icon } from '@/components/ui/Icon';
import { StatTile } from '@/components/ui/StatTile';
import { meterFault } from '@/lib/meter-faults';
import { Track } from '@/components/ui/Track';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Overview' };

const MON3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayMon = (d: string) => `${Number(d.slice(8, 10))} ${MON3[Number(d.slice(5, 7)) - 1]}`;
const mwh = (kwh: number) => inr(kwh / 1000, 2);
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
    redirect(user.permissions.has('view_billing') ? '/savings-bill' : user.permissions.has('view_iex') ? '/market/prices' : '/account');
  }
  const sp = await searchParams;
  const today = istToday();
  const current = today.slice(0, 7);
  const next = addMonths(current, 1);
  // the month in the URL, else the one picked last on a month page (cookie, see middleware.ts), else this month
  const askedMonth = one(sp.month) ?? await rememberedMonth();
  const selectedMonth = isYm(askedMonth) && askedMonth <= next ? askedMonth : current;
  const isCurrent = selectedMonth === current;
  const isNext = selectedMonth === next;
  // every link keeps the month, so the cookie follows the choice even when it is this month
  const keepMonth = selectedMonth;

  const view = await withUser(user.id, async (q) => {
    const scope = await loadScope(q);
    const sel = resolveSelection(scope, { client: sp.client, plant: sp.plant }, await rememberedScope());
    const lag = await syncLagMinutes(q);
    if (!sel) return { scope, sel: null, lag } as const;
    // the whole group (?plant=all): its figures load in their own reads, plant by plant (GroupOverview)
    if (sel.group && sel.plants.length > 1) return { scope, sel, lag, group: true } as const;
    const plantId = sel.plant.plant_id;
    // the bills history streams in after the page (see below), in its own read
    const [dataTo, latestAccount, now] = await Promise.all([
      lastReading(q, plantId),
      latestEnergyAccountMonth(q, plantId),
      !isNext && canEnergy ? loadSettlement(q, plantId, billFor('realised', selectedMonth, today)) : Promise.resolve(null),
    ]);
    // OA buckets for the selected month (from settlement when available, or forecast for next month)
    const nowBuckets: OaBucketsData | null = canEnergy
      ? now
        ? await loadOaBuckets(q, plantId, selectedMonth, {
            account: now.account, demandByBlock: now.demandByBlock,
            withData: now.days.withData, lastDay: now.days.withData ? now.days.to : null
          })
        : isNext
          ? await loadOaBuckets(q, plantId, selectedMonth)
          : null
      : null;
    // which OA sources the plant has (IEX, solar, or both): the buckets draw only those
    const oaSrc = canEnergy ? await plantOaSources(q, plantId) : null;
    const iexRate = now?.iex?.rate ?? null;
    // realised savings for current/past months, or projected savings (current month's trades) for next month
    let saved = null;
    let projSaved = null;
    if (canSavings && isNext) {
      const proj = await loadBillMonth(q, plantId, sel.plant.name, billFor('projected', selectedMonth, today), null);
      if (proj.rows.length) {
        const pt = proj.totals;
        const L = pt.losses;
        const lost = L.ctuKwh + L.stuKwh + L.distKwh;
        projSaved = {
          bill: selectedMonth,
          settledMwh: (L.days ? L.clearedKwh - lost : pt.volumeKwh) / 1000,
          savingsRs: pt.savings,
          paidRs: pt.iexCost,
          gridCostRs: pt.gridCost,
          belowPct: pt.percentBelow != null ? pt.percentBelow * 100 : null,
        };
      }
    } else if (canSavings) {
      const targetOa = addMonths(selectedMonth, -1);
      const [ty, tm] = targetOa.split('-').map(Number) as [number, number];
      const targetAccount = await loadEnergyAccount(q, plantId, ty, tm);
      if (targetAccount.length) {
        const inputs = await loadRealisedInputs(q, plantId, targetOa, selectedMonth);
        saved = { bill: selectedMonth, oa: targetOa, sv: billSavings(targetAccount, inputs) };
      } else if (isCurrent && latestAccount) {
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
    }
    // the saved month's IEX landed cost per block: shares its IEX cost out over the buckets' windows
    const iexByBlock = saved ? await iexLandedByBlock(q, plantId, saved.oa, today) : null;
    return { scope, sel, lag, dataTo, latestAccount, now, saved, projSaved, nowBuckets, oaSrc, iexRate, iexByBlock } as const;
  });

  if (!view.sel) {
    return (
      <Shell user={user} page="overview" liveBlock={currentBlock()} syncLag={view.lag} themeMode="light">
        <Empty title="No plants are assigned to your account yet" icon="factory">Ask your Joulewise contact to map your plants.</Empty>
      </Shell>
    );
  }
  if ('group' in view && canEnergy) {
    const gsel = view.sel;
    const groupMonths = [next, ...monthChoices(today)];
    const groupList = groupMonths.includes(selectedMonth) ? groupMonths : [...groupMonths, selectedMonth];
    return (
      <Shell user={user} page="overview" title={['Group', 'overview']} liveBlock={currentBlock()} syncLag={view.lag} themeMode="light">
        <ScopeBar scope={view.scope} client={gsel.client} plant={gsel.plant} denied={gsel.denied} group
          groupHref={href('/', { client: gsel.client.client_id, plant: 'all', month: keepMonth })}
          clientHref={(c) => href('/', { client: c.client_id, month: keepMonth })}
          plantHref={(p) => href('/', { client: gsel.client.client_id, plant: p.plant_id, month: keepMonth })}
          controls={<MonthPicker month={selectedMonth} options={groupList.map((m) => ({
            month: m, label: monthLabel(m), href: href('/', { client: gsel.client.client_id, plant: 'all', month: m }),
          }))} />} />
        {/* not streamed: harmony.js would shape a streamed folder before React hydrates it */}
        <GroupOverview userId={user.id} clientId={gsel.client.client_id} plants={gsel.plants} month={selectedMonth} today={today} />
      </Shell>
    );
  }
  if ('group' in view) redirect(href('/', { client: view.sel.client.client_id, plant: view.sel.plant.plant_id, month: keepMonth }));
  const { sel, now, saved, projSaved, dataTo, nowBuckets, oaSrc, iexRate, iexByBlock } = view;
  const base = { client: sel.client.client_id, plant: sel.plant.plant_id };
  const billLabel = monthLabel(selectedMonth);
  // pick the day in the selected month if the user came here for it, else the selected month on ToD settlement
  const settleHref = (b: string = isNext ? current : selectedMonth) => href('/energy', { ...base, view: 'settlement', bill: b && b !== current ? b : null });
  const savingsHref = (b?: string) => href('/savings-bill', { ...base, bill: b ?? null });

  // ---- selected month's bill so far (or full / projected month)
  const t = now?.settlement.total;
  const noMeter = !now || now.days.withData === 0;
  const daysNote = now && now.days.withData ? `to ${dayMon(now.days.to)}` : isCurrent ? 'no meter data yet' : 'no meter data';
  // OA used, grid and excess as the bill nets them: per DISCOM ToD window (the buckets), IEX first, so the tiles tie
  // to the bucket card: consumption − OA used = grid, and OA delivered − OA used = what the buckets still hold
  const bt = nowBuckets?.total;
  const hasProjDemand = isNext && Boolean(bt && nowBuckets?.projected);
  // surplus credited between windows counts as the IEX or solar it is (lib/oa-buckets.ts)
  const iexUsedKwh = bt ? bt.iexUsedKwh + bt.movedInIexKwh : t?.iexUsedKwh ?? 0;
  const solarUsedKwh = bt ? bt.solarUsedKwh + bt.movedInSolarKwh : t?.solarUsedKwh ?? 0;
  // solar banked in from the month before and used (lib/oa-banking.ts): part of the OA used
  const bankUsedKwh = bt?.bankUsedKwh ?? 0;
  const oaUsedKwh = iexUsedKwh + bankUsedKwh + solarUsedKwh;
  const bankedNote = bankUsedKwh > EPS ? ` · banked ${mwh(bankUsedKwh)}` : '';
  // this month's surplus solar, and what it banks into the next month after the 8% loss
  // a plant whose meter reads wrong (lib/meter-faults.ts): a finished month's tiles come from its read DISCOM bill, in
  // MVAh as the bill and the buckets count it
  const fault = meterFault(sel.plant.plant_id, selectedMonth);
  const fromBill = !isNext && !!fault && nowBuckets?.source === 'bill' && !!bt;
  const unit = fromBill ? 'MVAh' : 'MWh';
  const excessSolarNote = (kwh: number) => `Excess solar ${mwh(kwh)} ${unit}${bt && bt.bankOutKwh > EPS && nowBuckets?.banking?.outKnown ? ` → banked ${mwh(bt.bankOutKwh)}` : ''}`;
  const gridKwh = bt?.gridKwh ?? t?.gridKwh ?? 0;
  const excessIexKwh = bt?.iexLeftKwh ?? t?.excessIexKwh ?? 0;
  const excessSolarKwh = bt?.solarLeftKwh ?? t?.excessSolarKwh ?? 0;
  const excessIexRs = iexRate != null ? excessIexKwh * iexRate : null;
  const lastOa = addMonths(selectedMonth, -1);
  // OA over a window's OA-month consumption: the bill's extra purchased, not adjusted (lib/oa-buckets.ts)
  const overCapNote = bt && bt.overCapKwh > EPS ? `Over ${monthLabel(lastOa)} use ${mwh(bt.overCapKwh)} lapsed` : undefined;

  const choices = [next, ...monthChoices(today)];
  const monthList = choices.includes(selectedMonth) ? choices : [...choices, selectedMonth];
  const monthOptions = monthList.map((m) => ({
    month: m,
    label: monthLabel(m),
    href: href('/', { client: sel.client.client_id, plant: sel.plant.plant_id, month: m }),
  }));
  const scopeBar = (
    <ScopeBar scope={view.scope} client={sel.client} plant={sel.plant} denied={sel.denied}
      groupHref={canEnergy ? href('/', { client: sel.client.client_id, plant: 'all', month: keepMonth }) : undefined}
      clientHref={(c) => href('/', { client: c.client_id, month: keepMonth })}
      plantHref={(p) => href('/', { client: sel.client.client_id, plant: p.plant_id, month: keepMonth })}
      controls={<MonthPicker month={selectedMonth} options={monthOptions} />} />
  );

  const sv = saved?.sv;
  const folderSettled = isNext ? (projSaved?.settledMwh ?? null) : (sv?.settled ?? null);
  const folderSavings = isNext ? (projSaved?.savingsRs ?? null) : (sv?.savingsRs ?? null);
  const money = folderSavings != null ? rupeeParts(folderSavings) : null;
  const paid = isNext ? (projSaved?.paidRs ?? 0) : (sv ? sv.solarCostRs + sv.iexTotalRs : 0);
  const gridCostRs = isNext ? (projSaved?.gridCostRs ?? 0) : (sv?.finalGridCostRs ?? 0);
  const below = isNext ? (projSaved?.belowPct ?? null) : (sv?.finalGridCostRs && sv.savingsRs != null ? (sv.savingsRs / sv.finalGridCostRs) * 100 : null);
  const hasFolderData = isNext ? Boolean(projSaved) : Boolean(saved && sv);

  return (
    <Shell user={user} page="overview" liveBlock={currentBlock()} syncLag={view.lag} themeMode="light" dataTo={dataTo}>
      {scopeBar}

      <div className="ecv-ov-top">
        {canSavings ? (
          <div className="ecv-month-card">
          <Folder sheets={folderSettled != null ? <Sheet kicker={isNext ? 'MWh cleared' : 'MWh settled'}><b>{inr(folderSettled, 2)}</b></Sheet> : undefined}>
            <div className="eg-folder__head">
              <h2 className="eg-folder__title">{isNext ? 'Projected savings' : 'Realised savings'}</h2>
              <p className="eg-folder__sub">{isNext ? `${sel.plant.name} · ${billLabel} bill` : saved ? `${sel.plant.name} · ${monthLabel(saved.bill)} bill` : sel.plant.name}</p>
            </div>
            {hasFolderData ? (
              <div className="ecv-ov-hero">
                <div className="eg-overline ecv-on-folder-muted">{isNext ? 'Projected against the DISCOM bill' : 'Saved against the DISCOM bill'}</div>
                {money ? <div className="ecv-big ecv-big--money">{money.whole}<span>{money.paise}</span></div> : <div className="ecv-big">—</div>}
                <div className="ecv-ov-hero__row">
                  {below != null ? <Chip lg><Icon name="arrow-up" size={14} />{Math.abs(below).toFixed(1)}% {below >= 0 ? 'below' : 'above'} the grid cost</Chip> : null}
                  <Link className="eg-btn eg-btn--sm ecv-ov-hero__link" href={isNext ? href('/savings-bill', { ...base, view: 'projected' }) : savingsHref(saved!.bill)}>How it adds up<Icon name="arrow-right" size={14} /></Link>
                </div>
                {gridCostRs ? (
                  <Track value={paid / gridCostRs} left={`Paid ${rupees(paid)}`} leftNote={isNext ? 'IEX landed' : 'Solar and IEX'}
                    right={`Grid ${rupees(gridCostRs)}`} rightNote="What the DISCOM would have billed" />
                ) : null}
              </div>
            ) : (
              <p className="ecv-on-folder-muted ecv-ov-hero">{isNext
                ? `No daily savings statements for ${monthLabel(lastOa)} yet, so there is no projected ${billLabel} bill to show.`
                : isCurrent
                  ? 'No UPSLDC energy account has been loaded for this plant yet, so there is no realised bill to show.'
                  : `No UPSLDC energy account has been loaded for ${monthLabel(lastOa)}, so there is no ${billLabel} bill to show.`}</p>
            )}
          </Folder>
          <MonthChain plain steps={billChainSteps(selectedMonth)} />
          </div>
        ) : null}

        {canEnergy ? (
          <div className="ecv-tiles ecv-ov-tiles">
            <StatTile series="demand"
              label={isNext ? 'Projected consumption' : isCurrent ? 'Consumption so far' : 'Consumption'}
              icon="gauge"
              date={isNext ? `${billLabel} · ${nowBuckets?.projected ? `${nowBuckets.projected.basisDays}-day avg` : 'no meter data yet'}`
                : fromBill ? `${billLabel} · DISCOM bill${nowBuckets?.bill?.no ? ` ${nowBuckets.bill.no}` : ''}` : `${billLabel} · ${daysNote}`}
              value={isNext ? (hasProjDemand && bt ? mwh(bt.demandKwh) : '—') : fromBill ? mwh(bt!.demandKwh + bt!.carriedKwh) : (t && !noMeter ? mwh(t.demandKwh) : '—')}
              unit={unit}
              foot={fromBill && t && !noMeter ? `Meter ${mwh(t.demandKwh)} MWh: reads low` : undefined}
              footChip={fault && !isNext ? <Chip tone="warning" title={`${fault.note}. A finished month with a read DISCOM bill is taken from the bill.`}>Meter fault</Chip> : undefined} />
            <StatTile series="iex"
              label={isNext ? (hasProjDemand ? 'OA used (projected)' : 'OA forecast') : (noMeter ? 'OA delivered' : isCurrent ? 'OA used so far' : 'OA used')}
              icon="exchange"
              date={isNext
                ? (!nowBuckets || !bt ? `${monthLabel(lastOa)} forecast` : hasProjDemand ? `of ${mwh(bt.deliveredKwh - bt.bankKwh)} MWh forecast for ${monthLabel(lastOa)}${bt.bankKwh > EPS ? ` + ${mwh(bt.bankKwh)} banked` : ''}` : `${monthLabel(lastOa)} day-ahead forecast`)
                : fromBill ? `of ${mwh(bt!.deliveredKwh - bt!.bankKwh)} MVAh delivered for ${monthLabel(lastOa)}${bt!.bankKwh > EPS ? ` + ${mwh(bt!.bankKwh)} banked` : ''}`
                : (!now || !t ? `${monthLabel(lastOa)} OA` : noMeter ? `${monthLabel(now.oaMonth)} IEX and solar` : `of ${mwh(t.settledKwh)} MWh delivered for ${monthLabel(now.oaMonth)}`)}
              value={isNext ? (bt ? mwh(hasProjDemand ? oaUsedKwh : bt.iexKwh + bt.solarKwh) : '—') : fromBill ? mwh(oaUsedKwh) : (t ? mwh(noMeter ? t.settledKwh : oaUsedKwh) : '—')}
              unit={unit}
              foot={isNext
                ? (bt ? `IEX ${mwh(hasProjDemand ? iexUsedKwh : bt.iexKwh)} · solar ${mwh(hasProjDemand ? solarUsedKwh : bt.solarKwh)}${hasProjDemand ? bankedNote : ''}` : 'No forecast data yet')
                : (t ? `IEX ${mwh(noMeter ? t.iexKwh : iexUsedKwh)} · solar ${mwh(noMeter ? t.solarKwh : solarUsedKwh)}${noMeter ? '' : bankedNote}` : 'Account not loaded yet')} />
            <StatTile series="grid" label="Grid after settlement" icon="tower" date={isNext ? 'Projected from DISCOM' : 'Drawn from the DISCOM'}
              value={isNext ? (hasProjDemand && bt ? mwh(gridKwh) : '—') : fromBill || (t && !noMeter) ? mwh(gridKwh) : '—'} unit={unit} />
            <StatTile series="iex" label="Excess IEX" icon="bell" date="Settled beyond consumption"
              value={isNext ? (hasProjDemand && bt ? mwh(excessIexKwh) : '—') : fromBill || (t && !noMeter) ? mwh(excessIexKwh) : '—'} unit={unit}
              foot={isNext
                ? (hasProjDemand && bt && excessSolarKwh > EPS ? excessSolarNote(excessSolarKwh) : overCapNote)
                : (excessIexRs != null && excessIexKwh > EPS ? rupees(excessIexRs) : (fromBill || (t && !noMeter)) && excessSolarKwh > EPS ? excessSolarNote(excessSolarKwh) : overCapNote)}
              footChip={isNext ? (bt ? <Chip tone="warning">Projected</Chip> : undefined) : (now?.days.partial ? <Chip tone="warning">Provisional</Chip> : undefined)} />
          </div>
        ) : null}
      </div>

      {canEnergy ? (
        <div className="ecv-ov-row ecv-ov-row--stack">
          <OaBucketsPanel key={`${sel.plant.plant_id}:${selectedMonth}`} plantId={sel.plant.plant_id} current={selectedMonth} today={today} initial={nowBuckets}
            sources={oaSrc} settlementHref={settleHref()} costs={sv ? oaCostsIn(sv, iexByBlock) : null} />
        </div>
      ) : null}
    </Shell>
  );
}

// async function RecentBills({ history, plant, settleHref }: { history: Promise<ExcessBill[]>; plant: string; settleHref: (b?: string) => string }) {
//   const bills = await history;
//   if (!bills.length) return null;
//   return (
//     <Card title="Recent bills" sub={`${plant} · each bill settles the previous month’s OA power · MWh`}
//           actions={<Link className="eg-btn eg-btn--sm" href={settleHref()}>All bills<Icon name="arrow-right" size={14} /></Link>}>
//           <div className="ecv-table-wrap">
//             <table className="ecv-table">
//               <thead>
//                 <tr><th>Bill</th><th>OA month</th><th className="num">Consumption</th><th className="num">Settled</th><th className="num">Excess IEX</th><th>Status</th></tr>
//               </thead>
//               <tbody>
//                 {bills.slice(0, 6).map((b) => (
//                   <tr key={b.bill}>
//                     <td className="nowrap"><Link className="ecv-link" href={settleHref(b.bill)}>{monthLabel(b.bill)}</Link></td>
//                     <td className="nowrap">{monthLabel(b.oaMonth)}</td>
//                     <td className="num">{b.daysWithData ? mwh(b.consumptionKwh) : '—'}</td>
//                     <td className="num">{mwh(b.settledKwh)}</td>
//                     <td className="num">{b.excessIexKwh > EPS ? <Chip tone="warning">{mwh(b.excessIexKwh)}{b.excessIexRs != null ? ` · ${rupees(b.excessIexRs)}` : ''}</Chip> : '—'}</td>
//                     <td className="nowrap">{b.partial
//                       ? <Chip tone="warning">Provisional{b.daysTo ? ` · to ${dayMon(b.daysTo)}` : ''}</Chip>
//                       : <Chip tone="accent">Final</Chip>}</td>
//                   </tr>
//                 ))}
//               </tbody>
//             </table>
//           </div>
//         </Card>
//   );
// }
