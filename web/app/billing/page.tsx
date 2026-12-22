import { requireUser } from '@/lib/auth';
import { withUser } from '@/lib/db';
import { rememberedMonth, rememberedScope } from '@/lib/remembered';
import { lastReading } from '@/lib/queries/plant-load';
import { loadScope, resolveSelection } from '@/lib/queries/scope';
import { syncLagMinutes } from '@/lib/queries/sync';
import { resolveBillingMonths } from '@/lib/queries/billing';
import { loadSpec } from '@/lib/dashboard/load';
import { currentBlock } from '@/lib/time';
import { href, type SP } from '@/lib/page-params';
import { Shell } from '@/components/shell/Shell';
import { ScopeBar } from '@/components/shell/ScopeBar';
import { WidgetCell, WidgetGrid } from '@/components/widgets/WidgetGrid';
import { Card } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { Icon } from '@/components/ui/Icon';
import { BillViewer } from '@/components/widgets/billing/BillViewer';
import { BillHighlightProvider } from '@/components/widgets/billing/BillHighlight';
import { auditBill } from '@/lib/bill-audit';
import { DiscomBill } from '@/components/widgets/billing/DiscomBill';
import { CalculatedBill } from '@/components/widgets/billing/CalculatedBill';
import { MonthChain } from '@/components/widgets/savings/MonthChain';
import { addMonths } from '@/lib/bill-month';
import { billStore } from '@/lib/electricity-bill-ftp';
import { loadBillFiles, loadBillPages, loadDiscomBill } from '@/lib/queries/bill-reading';
import { saveBillReading } from './actions';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Billing & costing' };

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLabel = (m: string) => `${MON[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const isYm = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);

export default async function BillingPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireUser('view_billing');
  const sp = await searchParams;
  const months = resolveBillingMonths(sp.months);

  const view = await withUser(user.id, async (q) => {
    const scope = await loadScope(q);
    const sel = resolveSelection(scope, { client: sp.client, plant: sp.plant }, await rememberedScope());
    const lag = await syncLagMinutes(q);
    if (!sel) return { scope, sel: null, lag } as const;
    // the bill in the URL, else the month picked last on a month page (cookie, see middleware.ts)
    const billMonth = isYm(sp.bill) ? sp.bill : isYm(sp.month) ? sp.month : (await rememberedMonth()) ?? null;
    const [loaded, discom, dataTo] = await Promise.all([
      loadSpec(q, sel.client.client_id),
      loadDiscomBill(q, sel.plant.plant_id, billMonth),
      lastReading(q, sel.plant.plant_id),
    ]);
    const actualMonth = discom?.reading.consumption_month ?? billMonth;
    const billFiles = await loadBillFiles(q, sel.plant.plant_id, actualMonth);
    const billPages = await loadBillPages(q, billFiles.files.map((f) => f.id));
    return { scope, sel, lag, loaded, dataTo, discom, billFiles, billPages } as const;
  });

  if (!view.sel) {
    return (
      <Shell user={user} page="billing" liveBlock={currentBlock()} syncLag={view.lag} themeMode="light">
        <Empty title="No plants are assigned to your account yet" icon="factory">Ask your Joulewise contact to map your plants.</Empty>
      </Shell>
    );
  }
  const { sel, loaded } = view;
  // the three months the bill ties together: the OA month (the power drawn), the consumption month it bills, and the
  // month the DISCOM issues it, the same chain the savings page shows
  const consumptionMonth = view.discom?.reading.consumption_month ?? view.billFiles.month;
  const oaMonth = view.discom?.reading.oa_month ?? (consumptionMonth ? addMonths(consumptionMonth, -1) : null);
  const billingMonth = consumptionMonth ? addMonths(consumptionMonth, 1) : null;
  const isAdmin = user.permissions.has('admin_access');
  const filesHref = href('/reports/bills', { client: sel.client.client_id, plant: sel.plant.plant_id });
  const discomParams = { client: sel.client.client_id, plant: sel.plant.plant_id, ...(isYm(sp.month) ? { month: sp.month } : {}) };
  const showBillSplit = Boolean(view.discom || view.billFiles.files.length);
  const ftpReady = billStore.configured();
  return (
    <Shell user={user} page="billing" liveBlock={currentBlock()} syncLag={view.lag} themeMode={loaded.spec.theme.mode} dataTo={view.dataTo}>
      <details className="ecv-howcalc">
        <summary>Calculated from your meter readings, IEX trades and DISCOM tariffs. Your DISCOM and IEX invoices remain the official bills. <span>How is this calculated?</span></summary>
        <p>The same method as ergOS’s dashboard and bill, for every 15-minute block with a meter reading: IEX energy delivered = cleared energy less
          transmission losses; IEX cost = the trade’s landed cost plus cross-subsidy surcharge on the delivered energy. Grid energy = demand − solar − banked
          energy drawn − IEX energy delivered; grid cost = grid energy × DISCOM ToD rate × (1 + FPPCA). Solar cost = solar energy × solar tariff.
          Electricity duty, fixed and demand charges aren’t included. The Savings page uses ergOS’s daily savings statements instead, so its IEX cost can differ slightly.</p>
      </details>
      <ScopeBar scope={view.scope} client={sel.client} plant={sel.plant} denied={sel.denied}
        clientHref={(c) => href('/billing', { client: c.client_id })}
        plantHref={(p) => href('/billing', { client: sel.client.client_id, plant: p.plant_id })}
        controls={
          <a className="ecv-sheet ecv-sheet--excel ecv-export" download href={`/api/export/billing?plant=${sel.plant.plant_id}&months=${months}${view.discom?.basis === 'bill' ? `&bill=${view.discom.reading.consumption_month}` : ''}`}
            title="Excel: the DISCOM bill, one row per month, and every day">
            <Icon name="download" size={14} />Download Excel
          </a>
        } />

      <WidgetGrid palette={loaded.spec.theme.palette}>
        {showBillSplit ? (
        <>
          <WidgetCell span="full" type="billing.discom">
            <BillHighlightProvider figures={view.discom?.reading.figures ?? []} pages={view.billPages}
              audit={view.discom ? auditBill(view.discom.reading, view.discom.tod, view.discom.savings?.slots ?? null) : []}>
            {consumptionMonth && oaMonth && billingMonth ? (
              <MonthChain plain steps={[
                { kicker: 'OA month', month: monthLabel(oaMonth), note: 'IEX and solar drawn from the OA account' },
                { kicker: 'Consumption month', month: monthLabel(consumptionMonth), note: 'The power the bill settles' },
                { kicker: 'Billing month', month: monthLabel(billingMonth), note: 'DISCOM bill issued' },
              ]} />
            ) : null}
            <div id="discom-bill" className="ecv-bill-split">
              <div className="ecv-bill-split__left">
                {view.discom ? (
                  <>
                    <DiscomBill part="savings" bill={view.discom} plantId={sel.plant.plant_id} plantName={sel.plant.name} isAdmin={isAdmin}
                      params={discomParams} filesHref={filesHref} saveAction={saveBillReading.bind(null, sel.plant.plant_id)} />
                    <CalculatedBill bill={view.discom} />
                    <DiscomBill part="slots" bill={view.discom} plantId={sel.plant.plant_id} plantName={sel.plant.name} isAdmin={isAdmin}
                      params={discomParams} filesHref={filesHref} saveAction={saveBillReading.bind(null, sel.plant.plant_id)} />
                  </>
                ) : (
                  <Card title="Realised savings from the DISCOM bill"
                    sub={`${sel.plant.name}${view.billFiles.month ? ` · ${monthLabel(view.billFiles.month)}` : ''}`}>
                    <Empty title="Bill figures haven’t been read for this month yet" icon="file">
                      The uploaded bill is shown on the right. Realised savings and ToD slot breakdown will appear once the bill is extracted.
                    </Empty>
                  </Card>
                )}
              </div>
              <div className="ecv-bill-split__right">
                <BillViewer key={`${sel.plant.plant_id}:${view.billFiles.month ?? ''}`}
                  plantName={sel.plant.name}
                  month={view.discom?.reading.consumption_month ?? view.billFiles.month}
                  files={view.billFiles.files}
                  filesHref={filesHref}
                  ftpReady={ftpReady}
                  isAdmin={isAdmin} />
              </div>
            </div>
            </BillHighlightProvider>
          </WidgetCell>
          {view.discom?.savings ? (
            <WidgetCell span="full" type="billing.discom">
              <DiscomBill part="reconciliation" bill={view.discom} plantId={sel.plant.plant_id} plantName={sel.plant.name} isAdmin={isAdmin}
                params={discomParams} filesHref={filesHref} saveAction={saveBillReading.bind(null, sel.plant.plant_id)} />
            </WidgetCell>
          ) : null}
        </>
        ) : (
          <WidgetCell span="full" type="billing.discom">
            <Empty title="No DISCOM bills or open access data yet" icon="receipt">
              Upload a bill on <a href={filesHref}>Electricity bills</a> or wait for meter and UPSLDC data to arrive.
            </Empty>
          </WidgetCell>
        )}
      </WidgetGrid>
    </Shell>
  );
}
