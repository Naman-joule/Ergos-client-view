import { redirect } from 'next/navigation';
import { requireUser } from '@/lib/auth';
import { withUser } from '@/lib/db';
import { rememberedMonth, rememberedScope } from '@/lib/remembered';
import { loadScope, resolveSelection } from '@/lib/queries/scope';
import { latestStatementDate, loadBillMonth } from '@/lib/queries/savings';
import { syncLagMinutes } from '@/lib/queries/sync';
import { lastReading } from '@/lib/queries/plant-load';
import { earliestEnergyAccountMonth, latestEnergyAccountMonth, loadEnergyAccount } from '@/lib/queries/upsldc';
import { loadRealisedInputs, type RealisedInputs } from '@/lib/queries/realised';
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
import { MonthChain, billChainSteps } from '@/components/widgets/savings/MonthChain';
import { DiscomBill } from '@/components/widgets/billing/DiscomBill';
import { IexObligation } from '@/components/widgets/billing/IexObligation';
import { CalculatedBill } from '@/components/widgets/billing/CalculatedBill';
import { BillViewer } from '@/components/widgets/billing/BillViewer';
import { BillHighlightProvider } from '@/components/widgets/billing/BillHighlight';
import { Card } from '@/components/ui/Card';
import { Empty, Notice } from '@/components/ui/Empty';
import { Icon } from '@/components/ui/Icon';
import { saveBillReading } from '../billing/actions';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Savings and bill (review)' };

const PAGE = '/savings-bill';

/**
 * Review page: the savings (realised or projected) and the DISCOM bill for one bill month, on one page.
 * Built from the same loaders and components as /savings and /billing, which stay as they are.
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
  const projected = asked.view === 'projected';
  const months = resolveBillingMonths(sp.months);

  const view = await withUser(user.id, async (q) => {
    const scope = await loadScope(q);
    const sel = resolveSelection(scope, { client: sp.client, plant: sp.plant }, await rememberedScope());
    const lag = await syncLagMinutes(q);
    if (!sel) return { scope, sel: null, lag } as const;
    const loaded = await loadSpec(q, sel.client.client_id);
    const plantId = sel.plant.plant_id, plantName = sel.plant.name;
    const dataTo = await lastReading(q, plantId);
    let bm: BillMonth = asked;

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
    return { scope, sel, lag, loaded, dataTo, bm, savings, discom, billFiles, billPages } as const;
  });

  if (!view.sel) {
    return (
      <Shell user={user} page="savings-bill" liveBlock={currentBlock()} syncLag={view.lag} themeMode="light">
        <Empty title="No plants are assigned to your account yet" icon="factory">Ask your Joulewise contact to map your plants.</Empty>
      </Shell>
    );
  }
  const { sel, loaded, bm, savings, discom, billFiles, billPages } = view;
  const bill = monthLabel(bm.bill);
  const tradeMonth = monthLabel(addMonths(bm.bill, -1));
  const base = { client: sel.client.client_id, plant: sel.plant.plant_id };
  const keep: Record<string, string> = projected ? { view: 'projected' } : { bill: bm.bill };
  const realised = savings?.kind === 'realised' ? savings : null;
  const billMonths = monthChoices(`${current}-01`, 36, realised?.firstAccount && realised.firstAccount < bm.bill ? `${realised.firstAccount}-01` : `${bm.bill}-01`);
  const billOptions = (billMonths.includes(bm.bill) ? billMonths : [...billMonths, bm.bill])
    .map((m) => ({ month: m, label: `${monthLabel(m)} bill`, href: href(PAGE, { ...base, bill: m }) }));
  const filesHref = href('/reports/bills', base);
  const discomParams = { client: base.client, plant: base.plant };
  const widgets = canSavings ? visibleSavings(loaded.spec, user.permissions) : [];

  const controls = <>
    {canSavings ? (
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

  return (
    <Shell user={user} page="savings-bill" liveBlock={currentBlock()} syncLag={view.lag} themeMode={loaded.spec.theme.mode} dataTo={view.dataTo}>
      {loaded.error && user.permissions.has('manage_dashboards') ? <Notice>{loaded.error}</Notice> : null}
      {realised?.fellBack ? <Notice>No UPSLDC energy account for {sel.plant.name} for {monthLabel(addMonths(bm.bill, -1))} yet. Showing the {bill} bill, the latest one loaded.</Notice> : null}
      <ScopeBar scope={view.scope} client={sel.client} plant={sel.plant} denied={sel.denied}
        clientHref={(c) => href(PAGE, { client: c.client_id, ...keep })}
        plantHref={(p) => href(PAGE, { client: sel.client.client_id, plant: p.plant_id, ...keep })}
        controls={controls}
        below={<p className="ecv-clientnote ecv-billnote">
          {projected
            ? <>Projected: the {bill} bill settles IEX power traded in {tradeMonth}{savings?.kind === 'projected' && savings.data.rows.length ? ` (${formatRange(bm.trade.from, bm.trade.to)})` : ''}.</>
            : <>The {bill} bill settles the power consumed in {tradeMonth}. Settled units are what reached the meter after state transmission (STU) and DISCOM wheeling losses.</>}
        </p>} />

      {/* the three months: OA month, consumption month, billing month */}
      <MonthChain plain steps={billChainSteps(bm.bill)} />

      {canSavings && savings ? (
        <section aria-label="Savings" className="ecv-sb-section">
          <h2 className="ecv-sb-section__title">Savings <span>{projected ? 'projected from the daily statements' : 'realised from the UPSLDC energy account'}</span></h2>
          {savings.kind === 'realised' ? (
            savings.account.length ? (
              <Settlement rows={savings.account} bill={bm.bill} consumption={bm.trade} plantName={sel.plant.name} inputs={savings.realised} showChain={false} showDaily={false} showUnits={false} showBar={false} showFppa={false} showTodChips={false} />
            ) : (
              <Empty title={`No UPSLDC energy account for ${tradeMonth}`} icon="receipt">
                It hasn’t been loaded for {sel.plant.name} yet.{savings.latestAccount ? ` The latest loaded is ${monthLabel(billOfTrade(`${savings.latestAccount}-01`))}.` : ''}
              </Empty>
            )
          ) : savings.data.rows.length || savings.latest ? (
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
          {savings.kind === 'projected' && savings.data.repriced ? <p className="ecv-footnote ecv-muted">Grid cost is priced at {monthName(bm.bill)}’s DISCOM ToD tariff.</p> : null}
        </section>
      ) : null}

      {canBilling && !projected ? (
        <section aria-label="DISCOM bill" className="ecv-sb-section">
          <h2 className="ecv-sb-section__title">DISCOM bill <span>as billed for {bill}</span></h2>
          <BillHighlightProvider figures={discom?.reading.figures ?? []} pages={billPages}
            audit={discom ? auditBill(discom.reading, discom.tod, discom.savings?.slots ?? null) : []}>
            <div id="discom-bill" className="ecv-bill-split">
              <div className="ecv-bill-split__left">
                {discom ? (
                  <>
                    <DiscomBill part="savings" bill={discom} plantId={sel.plant.plant_id} plantName={sel.plant.name} isAdmin={user.permissions.has('admin_access')}
                      params={discomParams} filesHref={filesHref} saveAction={saveBillReading.bind(null, sel.plant.plant_id)} action={PAGE} />
                    <CalculatedBill bill={discom} />
                  </>
                ) : (
                  <Card title="Realised savings from the DISCOM bill" sub={`${sel.plant.name}${billFiles.month ? ` · ${monthLabel(billFiles.month)}` : ''}`}>
                    <Empty title="Bill figures haven’t been read for this month yet" icon="file">
                      The uploaded bill is shown on the right. Realised savings and ToD slot breakdown will appear once the bill is extracted.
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
          </BillHighlightProvider>
          {discom?.reading.oa_month ? (
            <div className="ecv-sb-section__wide">
              <IexObligation plantId={sel.plant.plant_id} month={discom.reading.oa_month.slice(0, 7)} />
            </div>
          ) : null}
          {!discom && !billFiles.files.length ? (
            <Notice>No DISCOM bill or open access data for {bill} yet. Upload one on <a href={filesHref}>Electricity bills</a>.</Notice>
          ) : null}
        </section>
      ) : null}
    </Shell>
  );
}
