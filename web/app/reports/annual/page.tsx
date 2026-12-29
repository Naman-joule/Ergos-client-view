import { requireUser } from '@/lib/auth';
import { withUser } from '@/lib/db';
import { rememberedScope } from '@/lib/remembered';
import { loadScope, resolveSelection } from '@/lib/queries/scope';
import { syncLagMinutes } from '@/lib/queries/sync';
import { annualYears, loadAnnual } from '@/lib/queries/annual';
import { fyLabel, fyOf, fyRange, isFy, summariseYear } from '@/lib/annual';
import { currentBlock, istToday } from '@/lib/time';
import { href, one, type SP } from '@/lib/page-params';
import { Shell } from '@/components/shell/Shell';
import { ScopeBar } from '@/components/shell/ScopeBar';
import { Card } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { Icon } from '@/components/ui/Icon';
import { AnnualReport } from '@/components/widgets/annual/AnnualReport';
import { PrintButton, YearPicker } from '@/components/widgets/annual/AnnualControls';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Annual summary' };

const PAGE = '/reports/annual';

/**
 * Reports › Annual summary: a plant's read DISCOM bills over a financial year, with what the plant spent on
 * electricity, the bills' components, each source's cost and the savings. Each month is the figure Savings & bill
 * shows for that bill (lib/annual.ts, lib/queries/annual.ts).
 */
export default async function AnnualSummaryPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireUser('view_billing');
  const canSavings = user.permissions.has('view_savings');
  const sp = await searchParams;
  const today = istToday();
  const asked = one(sp.fy);

  const view = await withUser(user.id, async (q) => {
    const scope = await loadScope(q);
    const sel = resolveSelection(scope, { client: sp.client, plant: sp.plant }, await rememberedScope());
    const lag = await syncLagMinutes(q);
    if (!sel) return { scope, sel: null, lag } as const;
    const { years, latest } = await annualYears(q, sel.plant.plant_id);
    const fy = isFy(asked) ? asked : latest ?? fyOf(today.slice(0, 7));
    const bills = years.includes(fy) ? await loadAnnual(q, sel.plant.plant_id, fy) : [];
    return { scope, sel, lag, years, fy, bills } as const;
  });

  if (!view.sel) {
    return (
      <Shell user={user} page="annual" liveBlock={currentBlock()} syncLag={view.lag} themeMode="light">
        <Empty title="No plants are assigned to your account yet" icon="factory">Ask your Joulewise contact to map your plants.</Empty>
      </Shell>
    );
  }
  const { sel, fy, years, bills } = view;
  const base = { client: sel.client.client_id, plant: sel.plant.plant_id };
  const summary = summariseYear(fy, bills, today);
  const options = (years.includes(fy) ? years : [...years, fy].sort().reverse())
    .map((y) => ({ fy: y, label: `${fyLabel(y)} · ${fyRange(y)}`, href: href(PAGE, { ...base, fy: y }) }));

  const controls = <>
    <YearPicker fy={fy} options={options} />
    {bills.length ? <>
      <PrintButton />
      <a className="ecv-sheet ecv-sheet--excel ecv-export" download href={href('/api/reports/annual', { plant: base.plant, fy })}
        title="Excel: one row per month, with the year's totals, and the bill components">
        <Icon name="download" size={14} />Download Excel
      </a>
    </> : null}
  </>;

  return (
    <Shell user={user} page="annual" liveBlock={currentBlock()} syncLag={view.lag} themeMode="light">
      <ScopeBar scope={view.scope} client={sel.client} plant={sel.plant} denied={sel.denied} controls={controls}
        clientHref={(c) => href(PAGE, { client: c.client_id, fy })}
        plantHref={(p) => href(PAGE, { client: sel.client.client_id, plant: p.plant_id, fy })} />
      {bills.length ? (
        <AnnualReport s={summary} savings={canSavings} plantName={sel.plant.name}
          monthHref={(m) => href('/savings-bill', { ...base, bill: m })} />
      ) : (
        <Card title={`Annual electricity summary · ${fyLabel(fy)}`} sub={`${sel.plant.name} · ${fyRange(fy)}`}>
          <Empty title={`No read bills for ${sel.plant.name} in ${fyLabel(fy)}`} icon="receipt">
            {years.length
              ? <>Bills have been read for {years.map(fyLabel).join(', ')}. Pick one above.</>
              : <>Bills appear here once they are uploaded on <a href={href('/reports/bills', base)}>Electricity bills</a> and read.</>}
          </Empty>
        </Card>
      )}
    </Shell>
  );
}
