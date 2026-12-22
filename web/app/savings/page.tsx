import { requireUser } from '@/lib/auth';
import { withUser } from '@/lib/db';
import { rememberedMonth, rememberedScope } from '@/lib/remembered';
import { loadScope, resolveSelection } from '@/lib/queries/scope';
import { latestStatementDate, loadBillMonth } from '@/lib/queries/savings';
import { syncLagMinutes } from '@/lib/queries/sync';
import { earliestEnergyAccountMonth, latestEnergyAccountMonth, loadEnergyAccount } from '@/lib/queries/upsldc';
import { loadRealisedInputs } from '@/lib/queries/realised';
import { loadSpec } from '@/lib/dashboard/load';
import { visibleSavings } from '@/lib/dashboard/registry';
import { addMonths, billFor, billOfTrade, monthLabel, monthName, resolveBillMonth, type BillMonth } from '@/lib/bill-month';
import { currentBlock, formatDate, formatDayMonth, formatRange, istToday } from '@/lib/time';
import { href, type SP } from '@/lib/page-params';
import { Shell } from '@/components/shell/Shell';
import { ScopeBar } from '@/components/shell/ScopeBar';
import { MonthPicker } from '@/components/shell/MonthPicker';
import { monthChoices } from '@/lib/month-period';
import { WidgetCell, WidgetGrid } from '@/components/widgets/WidgetGrid';
import { SavingsWidgetView } from '@/components/widgets/savings/SavingsWidgets';
import { Settlement } from '@/components/widgets/savings/Settlement';
import { Empty, Notice } from '@/components/ui/Empty';
import { isInternal } from '@/lib/audience';
import { Icon } from '@/components/ui/Icon';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Savings' };

export default async function SavingsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireUser('view_savings');
  const sp = await searchParams;
  const today = istToday();
  const current = today.slice(0, 7);
  // the bill in the URL, else the month picked last on a month page (cookie, see middleware.ts); a from= date wins
  const asked = resolveBillMonth({ ...sp, bill: sp.bill ?? (sp.from ? undefined : await rememberedMonth()) }, today);

  const view = await withUser(user.id, async (q) => {
    const scope = await loadScope(q);
    const sel = resolveSelection(scope, { client: sp.client, plant: sp.plant }, await rememberedScope());
    const lag = await syncLagMinutes(q);
    if (!sel) return { scope, sel: null, lag } as const;
    const loaded = await loadSpec(q, sel.client.client_id);
    const profile = loaded.spec.pages.savings.widgets.find((w) => w.type === 'savings.profile');
    const days = profile && 'days' in profile ? profile.days : null;
    const { plant_id: plantId, name: plantName } = sel.plant;
    let bm: BillMonth = asked;

    if (bm.view === 'realised') {
      // Realised: only UPSLDC's energy account for the month the bill settles. With no bill in the URL and none
      // loaded for that month yet, show the latest month that is loaded instead of an empty page.
      const accountOf = (b: BillMonth) => { const [y, m] = b.trade.from.split('-').map(Number) as [number, number]; return loadEnergyAccount(q, plantId, y, m); };
      let account = await accountOf(bm);
      const latestAccount = account.length ? null : await latestEnergyAccountMonth(q, plantId);
      let fellBack = false;
      if (latestAccount && !bm.explicit && billOfTrade(`${latestAccount}-01`) <= current) {
        bm = billFor('realised', billOfTrade(`${latestAccount}-01`), today);
        account = await accountOf(bm);
        fellBack = true;
      }
      // savings inputs: IEX and solar for the OA month (the bill's trade month), the grid ToD tariff for the
      // consumption month (the bill month)
      const realised = account.length ? await loadRealisedInputs(q, plantId, bm.trade.from.slice(0, 7), bm.bill) : null;
      const firstAccount = await earliestEnergyAccountMonth(q, plantId);
      return { scope, sel, lag, loaded, bm, account, latestAccount, firstAccount, fellBack, realised, data: null, latest: null } as const;
    }

    // Projected: ergOS's savings statements for the next bill, re-priced at its tariff.
    const data = await loadBillMonth(q, plantId, plantName, bm, days);
    const latest = data.rows.length ? null : await latestStatementDate(q, plantId, plantName);
    return { scope, sel, lag, loaded, bm, data, latest, account: [], latestAccount: null, firstAccount: null, fellBack: false, realised: null } as const;
  });

  if (!view.sel) {
    return (
      <Shell user={user} page="savings" liveBlock={currentBlock()} syncLag={view.lag} themeMode="light">
        <Empty title="No plants are assigned to your account yet" icon="factory">Ask your Joulewise contact to map your plants.</Empty>
      </Shell>
    );
  }
  const { sel, loaded, data, bm, latest, fellBack, account, latestAccount, firstAccount, realised } = view;
  const widgets = visibleSavings(loaded.spec, user.permissions);
  const internal = isInternal(user);
  const projected = bm.view === 'projected';
  const bill = monthLabel(bm.bill);
  const tradeMonth = monthLabel(addMonths(bm.bill, -1));

  // Switching plant or client keeps the tab, and on Realised a bill the user picked.
  const keep: Record<string, string> = projected ? { view: 'projected' } : asked.explicit ? { bill: asked.bill } : {};
  const base = { client: sel.client.client_id, plant: sel.plant.plant_id };
  // a picked bill is always written in the link (even this month's), so the month choice sticks
  const realisedHref = (b?: string) => href('/savings', { ...base, bill: b ?? null });
  const latestBill = latest ? billOfTrade(latest) : null;
  const latestHref = latestBill ? (latestBill > current ? href('/savings', { ...base, view: 'projected' }) : realisedHref(latestBill)) : null;
  const accountBill = latestAccount ? billOfTrade(`${latestAccount}-01`) : null;
  // Realised bills to pick from, newest first: this month's back to the first bill with a UPSLDC account (else 24 months),
  // always including the bill on screen
  const firstBill = firstAccount ? billOfTrade(`${firstAccount}-01`) : null;
  const billMonths = monthChoices(`${current}-01`, 36, firstBill && firstBill < bm.bill ? `${firstBill}-01` : `${bm.bill}-01`);
  const billOptions = (billMonths.includes(bm.bill) ? billMonths : [...billMonths, bm.bill])
    .map((m) => ({ month: m, label: `${monthLabel(m)} bill`, href: realisedHref(m) }));

  const controls = <>
    <nav className="eg-seg eg-seg--glass ecv-modes" aria-label="Savings">
      <a href={realisedHref(asked.view === 'realised' && asked.explicit ? asked.bill : undefined)} aria-current={!projected ? 'true' : undefined}>Realised savings</a>
      <a href={href('/savings', { ...base, view: 'projected' })} aria-current={projected ? 'true' : undefined}>Projected savings</a>
    </nav>
    {projected ? (
      <span className="eg-chip eg-chip--lg"><Icon name="calendar" size={14} />{bill} bill</span>
    ) : (
      <>
        <MonthPicker month={bm.bill} options={billOptions} />
      </>
    )}
  </>;

  const tariffNote = data?.tariffFallback
    ? ` ${monthName(bm.bill)}’s DISCOM ToD tariff isn’t published yet, so the grid cost uses ${monthLabel(data.tariffFallback)}’s.`
    : '';
  const below = data ? (
    <p className="ecv-clientnote ecv-billnote">
      Projected: the {bill} bill settles IEX power traded in {tradeMonth}
      {data.rows.length ? ` (${formatRange(bm.trade.from, bm.trade.to)})` : ''}.
      {data.repriced ? ` Grid cost is priced at ${monthName(bm.bill)}’s DISCOM ToD tariff.` : ''}{tariffNote}
    </p>
  ) : (
    <p className="ecv-clientnote ecv-billnote">
      The {bill} bill settles the power consumed in {tradeMonth}. Settled units are what reached the meter after state transmission (STU) and DISCOM wheeling losses.
    </p>
  );

  return (
    <Shell user={user} page="savings" liveBlock={currentBlock()} syncLag={view.lag} themeMode={loaded.spec.theme.mode}>
      {loaded.error && user.permissions.has('manage_dashboards') ? <Notice>{loaded.error}</Notice> : null}
      {fellBack ? <Notice>No UPSLDC energy account for {sel.plant.name} for {monthLabel(addMonths(asked.bill, -1))} yet. Showing the {bill} bill, the latest one loaded.</Notice> : null}
      {data ? <>
      {!data.rows.length && latest && !fellBack ? (
        <Notice>No statements for {sel.plant.name} in {tradeMonth}, so {bm.partial ? `nothing for the ${bill} bill yet` : `the ${bill} bill has no IEX savings`}. Its latest statement is for {formatDate(latest)}.
          {latestHref ? <> <a className="ecv-link" href={latestHref}>Show the {monthLabel(latestBill!)} bill</a></> : null}</Notice>
      ) : null}
      {internal && !data.repriced && data.rows.length ? (
        <Notice>This database has no app_tod_schedule, so grid costs are ergOS’s own, at the trade month’s tariff, not re-priced at the bill month’s.</Notice>
      ) : null}
      {/* data-quality detail for Joulewise staff; clients get one plain line */}
      {internal && data.totals.impliedDays > 0 ? (
        <Notice>ergOS stores no grid cost for {data.totals.impliedDays} day{data.totals.impliedDays === 1 ? '' : 's'} in this period. Savings are ergOS’s own figures;
          the grid cost and benchmark for {data.totals.impliedDays === 1 ? 'that day' : 'those days'} are worked back from them (IEX cost + savings) and marked ≈.</Notice>
      ) : null}
      {internal && data.totals.estimatedDays > 0 ? (
        <Notice>ergOS has no savings figure for {data.totals.estimatedDays} day{data.totals.estimatedDays === 1 ? '' : 's'} in this period.
          For {data.totals.estimatedDays === 1 ? 'it' : 'those days'}, the benchmark, grid cost and savings are estimated from the plant’s DISCOM ToD tariff
          (its voltage level plus FPPCA, per cleared 15-minute block) and marked ≈. They will be replaced by ergOS’s figures once ergOS prices {data.totals.estimatedDays === 1 ? 'that day' : 'those days'}.</Notice>
      ) : null}
      {!internal && data.totals.impliedDays + data.totals.estimatedDays > 0 ? (
        <p className="ecv-clientnote">Figures marked ≈ ({data.totals.impliedDays + data.totals.estimatedDays} day{data.totals.impliedDays + data.totals.estimatedDays === 1 ? '' : 's'}) are provisional and will update once the day’s statement is final.</p>
      ) : null}
      {!data.rows.length && !latest ? <Notice>No daily savings statements for {sel.plant.name} yet. They appear once they’re final, usually the day after trading.</Notice> : null}
      </> : null}
      <ScopeBar scope={view.scope} client={sel.client} plant={sel.plant} denied={sel.denied}
        clientHref={(c) => href('/savings', { client: c.client_id, ...keep })}
        plantHref={(p) => href('/savings', { client: sel.client.client_id, plant: p.plant_id, ...keep })}
        controls={controls} below={below} sticky={controls} />
      {data && data.rows.length && bm.partial ? (
        <div className="ecv-banner ecv-banner--warn" role="status"><Icon name="clock" size={18} />
          <span>{tradeMonth} isn’t over yet: this shows trades up to <b>{formatDayMonth(bm.trade.to)}</b>, and the bill grows as each day’s statement is final.</span></div>
      ) : null}
      {data ? (widgets.length ? (
        <WidgetGrid palette={loaded.spec.theme.palette}>
          {widgets.map((w) => (
            <WidgetCell key={w.type} span={w.span} type={w.type}>
              <SavingsWidgetView w={w} ctx={{ data, plant: sel.plant, period: bm.trade, bill: bm.bill, view: bm.view }} />
            </WidgetCell>
          ))}
        </WidgetGrid>
      ) : <Empty title="No widgets to show" icon="apps">This layout has no widgets your role can see.</Empty>)
      : account.length ? <Settlement rows={account} bill={bm.bill} consumption={bm.trade} plantName={sel.plant.name} inputs={realised} />
      : (
        <Empty title={`No UPSLDC energy account for ${tradeMonth}`} icon="receipt">
          It hasn’t been loaded for {sel.plant.name} yet.
          {accountBill && accountBill !== bm.bill && accountBill <= current
            ? <> <a className="ecv-link" href={realisedHref(accountBill)}>Show the {monthLabel(accountBill)} bill</a>, the latest loaded.</> : null}
        </Empty>
      )}
    </Shell>
  );
}
