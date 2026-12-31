import { redirect } from 'next/navigation';
import { requireUser } from '@/lib/auth';
import { withUser } from '@/lib/db';
import { rememberedMonth, rememberedScope } from '@/lib/remembered';
import { loadScope, resolveSelection } from '@/lib/queries/scope';
import { latestStatementDate, loadBillMonth } from '@/lib/queries/savings';
import { syncLagMinutes } from '@/lib/queries/sync';
import { lastReading } from '@/lib/queries/plant-load';
import { earliestEnergyAccountMonth, latestEnergyAccountMonth, loadEnergyAccount } from '@/lib/queries/upsldc';
import { type RealisedInputs } from '@/lib/queries/realised';
import { loadRealised as loadRealisedInputs } from '@/lib/queries/settlement';
import { loadBillFiles, loadBillPages, loadDiscomBill } from '@/lib/queries/bill-reading';
import { resolveBillingMonths } from '@/lib/queries/billing';
import { loadSpec } from '@/lib/dashboard/load';
import { visibleSavings } from '@/lib/dashboard/registry';
import { addMonths, billFor, billOfTrade, monthLabel, monthName, resolveBillMonth, type BillMonth } from '@/lib/bill-month';
import { auditBill } from '@/lib/bill-audit';
import { billStore } from '@/lib/electricity-bill-ftp';
import { monthChoices } from '@/lib/month-period';
import { currentBlock, formatDayMonth, formatRange, istToday } from '@/lib/time';
import { href, type SP } from '@/lib/page-params';
import { Shell } from '@/components/shell/Shell';
import { ScopeBar } from '@/components/shell/ScopeBar';
import { MonthPicker } from '@/components/shell/MonthPicker';
import { WidgetCell, WidgetGrid } from '@/components/widgets/WidgetGrid';
import { SavingsWidgetView } from '@/components/widgets/savings/SavingsWidgets';
import { Settlement } from '@/components/widgets/savings/Settlement';
import { MonthChips } from '@/components/widgets/savings/MonthChain';
import { DiscomBill } from '@/components/widgets/billing/DiscomBill';
import { IexObligation } from '@/components/widgets/billing/IexObligation';
import { CalculatedBill } from '@/components/widgets/billing/CalculatedBill';
import { BillViewer } from '@/components/widgets/billing/BillViewer';
import { BillHighlightProvider } from '@/components/widgets/billing/BillHighlight';
import { BillSummary } from '@/components/widgets/billing/BillSummary';
import { SbTabs, type SbTab } from '@/components/widgets/billing/SbTabs';
import { ConsolidatedBilling } from '@/components/widgets/billing/ConsolidatedBilling';
import { consolidatedOa, type ConsolidatedOa } from '@/components/widgets/billing/CalculatedBill';
import { consolidate } from '@/lib/consolidated-billing';
import { loadPlantMonths } from '@/lib/queries/consolidated';
import { billSavings } from '@/lib/realised-bill';
import { Card } from '@/components/ui/Card';
import { Empty, Notice } from '@/components/ui/Empty';
import { Icon } from '@/components/ui/Icon';
import { saveBillReading } from './actions';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Savings and bill' };

const PAGE = '/savings-bill';

/**
 * The savings (realised or projected) and the DISCOM bill for one bill month, on one page. It replaced the separate
 * Savings and Billing pages; /savings and /billing redirect here (next.config.ts).
 * Each half needs its own permission: view_savings for the savings, view_billing for the bill.
 */
export default async function SavingsBillPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireUser();
  const canSavings = user.permissions.has('view_savings');
  const canBilling = user.permissions.has('view_billing');
  if (!canSavings && !canBilling) redirect('/account');

  const sp = await searchParams;
  const today = istToday();
  const current = today.slice(0, 7);
  // the bill in the URL, else the month picked last on a month page (cookie, see middleware.ts); a from= date wins
  const asked = resolveBillMonth({
    ...sp,
    view: canSavings ? sp.view : undefined,
    bill: sp.bill ?? (sp.from ? undefined : await rememberedMonth()),
  }, today);
  const months = resolveBillingMonths(sp.months);

  const view = await withUser(user.id, async (q) => {
    const scope = await loadScope(q);
    const sel = resolveSelection(scope, { client: sp.client, plant: sp.plant }, await rememberedScope());
    const lag = await syncLagMinutes(q);
    if (!sel) return { scope, sel: null, lag, consolidated: null, firstAccount: null, projected: false } as const;
    // "All plants" is the consolidated view: realised only, no bill documents. It comes from ?plant=all or, with no
    // plant in the address, from the scope remembered on another page (the Overview's All plants), as the pickers show.
    const allPlants = !!sel.all;
    const projected = asked.view === 'projected' && !allPlants;
    const loaded = await loadSpec(q, sel.client.client_id);
    const plantId = sel.plant.plant_id, plantName = sel.plant.name;
    const dataTo = await lastReading(q, plantId);
    let bm: BillMonth = asked;

    // "All plants": each plant's figures for the month, summed on the page; the single-plant parts below are skipped
    if (allPlants) {
      const consolidated = await loadPlantMonths(q, sel.plants, bm, { savings: canSavings && !projected, billing: canBilling });
      // the earliest energy account of any plant: the month picker lists back to it, as it does for one plant
      let firstAccount: string | null = null;
      for (const p of sel.plants) {
        const f = await earliestEnergyAccountMonth(q, p.plant_id);
        if (f && (!firstAccount || f < firstAccount)) firstAccount = f;
      }
      return {
        scope, sel, lag, loaded, dataTo, bm, consolidated, firstAccount, projected, savings: null, discom: null,
        billFiles: { month: null, files: [] } as Awaited<ReturnType<typeof loadBillFiles>>,
        billPages: [] as Awaited<ReturnType<typeof loadBillPages>>,
      };
    }

    // ---- savings
    type Savings =
      | { kind: 'realised'; account: Awaited<ReturnType<typeof loadEnergyAccount>>; latestAccount: string | null; firstAccount: string | null; fellBack: boolean; realised: RealisedInputs | null }
      | { kind: 'projected'; data: Awaited<ReturnType<typeof loadBillMonth>>; latest: string | null };
    let savings: Savings | null = null;
    if (canSavings && !projected) {
      const accountOf = (b: BillMonth) => { const [y, m] = b.trade.from.split('-').map(Number) as [number, number]; return loadEnergyAccount(q, plantId, y, m); };
      let account = await accountOf(bm);
      const latestAccount = account.length ? null : await latestEnergyAccountMonth(q, plantId);
      let fellBack = false;
      if (latestAccount && !bm.explicit && billOfTrade(`${latestAccount}-01`) <= current) {
        bm = billFor('realised', billOfTrade(`${latestAccount}-01`), today);
        account = await accountOf(bm);
        fellBack = true;
      }
      const realised = account.length ? await loadRealisedInputs(q, plantId, bm.trade.from.slice(0, 7), bm.bill) : null;
      const firstAccount = await earliestEnergyAccountMonth(q, plantId);
      savings = { kind: 'realised', account, latestAccount, firstAccount, fellBack, realised };
    } else if (canSavings) {
      const profile = loaded.spec.pages.savings.widgets.find((w) => w.type === 'savings.profile');
      const days = profile && 'days' in profile ? profile.days : null;
      const data = await loadBillMonth(q, plantId, plantName, bm, days);
      const latest = data.rows.length ? null : await latestStatementDate(q, plantId, plantName);
      savings = { kind: 'projected', data, latest };
    }

    // ---- DISCOM bill: the bill month the savings settled on (or the one asked for)
    let discom: Awaited<ReturnType<typeof loadDiscomBill>> = null;
    let billFiles: Awaited<ReturnType<typeof loadBillFiles>> = { month: null, files: [] };
    let billPages: Awaited<ReturnType<typeof loadBillPages>> = [];
    if (canBilling && !projected) {
      discom = await loadDiscomBill(q, plantId, bm.bill);
      billFiles = await loadBillFiles(q, plantId, discom?.reading.consumption_month ?? bm.bill);
      billPages = await loadBillPages(q, billFiles.files.map((f) => f.id));
    }
    return { scope, sel, lag, loaded, dataTo, bm, savings, discom, billFiles, billPages, consolidated: null, firstAccount: null, projected };
  });

  if (!view.sel) {
    return (
      <Shell user={user} page="savings-bill" liveBlock={currentBlock()} syncLag={view.lag} themeMode="light">
        <Empty title="No plants are assigned to your account yet" icon="factory">Ask your Joulewise contact to map your plants.</Empty>
      </Shell>
    );
  }
  const { sel, loaded, bm, savings, discom, billFiles, billPages, projected } = view;
  const consolidated = sel.all && view.consolidated ? consolidate(view.consolidated, billSavings) : null;
  const oa = sel.all && view.consolidated ? consolidatedOa(view.consolidated.flatMap((p) => (p.discom ? [p.discom] : []))) : null;
  // each plant's own table, from the same function the combined one adds them up with: they always agree
  const oaByPlant: Record<number, ConsolidatedOa | null> = Object.fromEntries(
    (sel.all && view.consolidated ? view.consolidated : []).map((p) => [p.plantId, p.discom ? consolidatedOa([p.discom]) : null]));
  const bill = monthLabel(bm.bill);
  const tradeMonth = monthLabel(addMonths(bm.bill, -1));
  const base = { client: sel.client.client_id, plant: sel.all ? 'all' : sel.plant.plant_id };
  const keep: Record<string, string> = projected ? { view: 'projected' } : { bill: bm.bill };
  const realised = savings?.kind === 'realised' ? savings : null;
  const firstAccount = sel.all ? view.firstAccount : realised?.firstAccount ?? null;
  const billMonths = monthChoices(`${current}-01`, 36, firstAccount && firstAccount < bm.bill ? `${firstAccount}-01` : `${bm.bill}-01`);
  const billOptions = (billMonths.includes(bm.bill) ? billMonths : [...billMonths, bm.bill])
    .map((m) => ({ month: m, label: `${monthLabel(m)} bill`, href: href(PAGE, { ...base, bill: m }) }));
  const filesHref = href('/reports/bills', base);
  const discomParams = { client: base.client, plant: base.plant };
  const widgets = canSavings ? visibleSavings(loaded.spec, user.permissions) : [];

  const controls = <>
    {canSavings && !sel.all ? (
      <nav className="eg-seg eg-seg--glass ecv-modes" aria-label="Savings">
        <a href={href(PAGE, { ...base, bill: bm.bill })} aria-current={!projected ? 'true' : undefined}>Realised</a>
        <a href={href(PAGE, { ...base, view: 'projected' })} aria-current={projected ? 'true' : undefined}>Projected</a>
      </nav>
    ) : null}
    {projected ? <span className="eg-chip eg-chip--lg"><Icon name="calendar" size={14} />{bill} bill</span>
      : <MonthPicker month={bm.bill} options={billOptions} />}
    {canBilling && discom ? (
      <a className="ecv-sheet ecv-sheet--excel ecv-export" download href={`/api/export/billing?plant=${base.plant}&months=${months}&bill=${discom.reading.consumption_month}`}
        title="Excel: the DISCOM bill, one row per month, and every day">
        <Icon name="download" size={14} />Download Excel
      </a>
    ) : null}
  </>;

  const account = realised && realised.account.length ? realised : null;
  const consumption = monthLabel(bm.bill);
  const issued = !!discom && discom.basis === 'bill';
  const noAccount = realised && !account ? (
    <Card title="Savings" sub={`Realised · from the UPSLDC energy account`}>
      <Empty title={`No UPSLDC energy account for ${tradeMonth}`} icon="receipt">
        It hasn’t been loaded for {sel.plant.name} yet.{realised.latestAccount ? ` The latest loaded is ${monthLabel(billOfTrade(`${realised.latestAccount}-01`))}.` : ''}
      </Empty>
    </Card>
  ) : null;
  const noBill = (
    <Card title={`DISCOM bill · ${consumption}`} sub={sel.plant.name}>
      <Empty title="No bill or estimate for this month yet" icon="file">
        {billFiles.files.length ? 'The uploaded bill is under Actual bill; its figures appear once it’s read.' : <>Upload one on <a href={filesHref}>Electricity bills</a>.</>}
      </Empty>
    </Card>
  );
  const settleProps = account ? { rows: account.account, bill: bm.bill, consumption: bm.trade, plantName: sel.plant.name, inputs: account.realised } : null;
  const billProps = discom ? {
    bill: discom, plantId: sel.plant.plant_id, plantName: sel.plant.name, isAdmin: user.permissions.has('admin_access'),
    params: discomParams, filesHref, saveAction: saveBillReading.bind(null, sel.plant.plant_id), action: PAGE,
  } : null;
  const tabs: (SbTab | null)[] = [
    canBilling ? {
      id: 'bill', label: 'Bill detail', panel: discom ? (
        <div className="ecv-sb-stack">
          <p className="ecv-sb-note">Savings worked out from this bill, for checking. The savings at the top come from the UPSLDC energy account.</p>
          <DiscomBill part="savings" {...billProps!} />
          <DiscomBill part="slots" {...billProps!} />
        </div>
      ) : noBill,
    } : null,
    canSavings ? {
      id: 'savings', label: 'How the savings add up', panel: settleProps
        ? <div className="ecv-sb-stack"><Settlement {...settleProps} part="detail" showDaily={false} showTodChips={false} /></div>
        : noAccount ?? <Notice>No savings for this month.</Notice>,
    } : null,
    canBilling ? {
      id: 'file', label: 'Actual bill comparison', panel: (
        <div className="ecv-sb-stack">
          <div className="ecv-bill-split">
            <div className="ecv-bill-split__left">
              {discom ? <CalculatedBill bill={discom} /> : (
                <Card title="Bill figures" sub={`${sel.plant.name}${billFiles.month ? ` · ${monthLabel(billFiles.month)}` : ''}`}>
                  <Empty title="Bill figures haven’t been read for this month yet" icon="file">
                    The uploaded bill is shown on the right. Its figures are checked here once the bill is read.
                  </Empty>
                </Card>
              )}
            </div>
            <div className="ecv-bill-split__right">
              <BillViewer key={`${sel.plant.plant_id}:${billFiles.month ?? ''}`}
                plantName={sel.plant.name}
                month={discom?.reading.consumption_month ?? billFiles.month}
                files={billFiles.files}
                filesHref={filesHref}
                ftpReady={billStore.configured()}
                isAdmin={user.permissions.has('admin_access')} />
            </div>
          </div>
          {discom?.reading.oa_month ? <IexObligation plantId={sel.plant.plant_id} month={discom.reading.oa_month.slice(0, 7)} /> : null}
        </div>
      ),
    } : null,
  ];

  return (
    <Shell user={user} page="savings-bill" liveBlock={currentBlock()} syncLag={view.lag} themeMode={loaded.spec.theme.mode} dataTo={view.dataTo}>
      {loaded.error && user.permissions.has('manage_dashboards') ? <Notice>{loaded.error}</Notice> : null}
      {realised?.fellBack ? <Notice>No UPSLDC energy account for {sel.plant.name} for {tradeMonth} yet. Showing the {bill} bill, the latest one loaded.</Notice> : null}
      <ScopeBar scope={view.scope} client={sel.client} plant={sel.plant} denied={sel.denied}
        all={{ href: href(PAGE, { client: sel.client.client_id, plant: 'all', ...keep }), count: sel.plants.length, selected: !!sel.all }}
        clientHref={(c) => href(PAGE, { client: c.client_id, ...keep })}
        plantHref={(p) => href(PAGE, { client: sel.client.client_id, plant: p.plant_id, ...keep })}
        controls={controls} />

      <MonthChips bill={bm.bill} issued={issued}
        note={projected
          ? `Projected: the ${bill} bill settles IEX power traded in ${tradeMonth}${savings?.kind === 'projected' && savings.data.rows.length ? ` (${formatRange(bm.trade.from, bm.trade.to)})` : ''}.`
          : undefined} />

      {sel.all ? (
        consolidated ? <ConsolidatedBilling data={consolidated} oa={oa} oaByPlant={oaByPlant} plantCount={sel.plants.length} bill={bill} tradeMonth={tradeMonth}
          plantHref={Object.fromEntries(sel.plants.map((p) => [p.plant_id, href(PAGE, { client: sel.client.client_id, plant: p.plant_id, ...keep })]))} /> : null
      ) : projected ? (
        canSavings && savings?.kind === 'projected' ? (
          <section aria-label="Savings" className="ecv-sb-section">
            {savings.data.rows.length || savings.latest ? (
              <WidgetGrid palette={loaded.spec.theme.palette}>
                {widgets.map((w) => (
                  <WidgetCell key={w.type} span={w.span} type={w.type}>
                    <SavingsWidgetView w={w} ctx={{ data: savings.data, plant: sel.plant, period: bm.trade, bill: bm.bill, view: bm.view }} />
                  </WidgetCell>
                ))}
              </WidgetGrid>
            ) : (
              <Notice>No daily savings statements for {sel.plant.name} yet. They appear once they’re final, usually the day after trading.</Notice>
            )}
            {savings.data.repriced ? <p className="ecv-footnote ecv-muted">Grid cost is priced at {monthName(bm.bill)}’s DISCOM ToD tariff.</p> : null}
          </section>
        ) : null
      ) : (
        <BillHighlightProvider figures={discom?.reading.figures ?? []} pages={billPages}
          audit={discom ? auditBill(discom.reading, discom.tod, discom.savings?.slots ?? null) : []}>
          <div className="ecv-sb-top">
            {canBilling ? (discom ? <BillSummary bill={discom} /> : noBill) : null}
            {canSavings ? (settleProps ? <Settlement {...settleProps} part="hero" /> : noAccount) : null}
          </div>
          {canSavings && settleProps ? <Settlement {...settleProps} part="bar" /> : null}
          <SbTabs tabs={tabs.filter((t): t is SbTab => t != null)} initial={typeof sp.tab === 'string' ? sp.tab : ''} />
        </BillHighlightProvider>
      )}
    </Shell>
  );
}
