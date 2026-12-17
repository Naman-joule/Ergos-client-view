import { requireUser } from '@/lib/auth';
import { withUser } from '@/lib/db';
import { rememberedScope } from '@/lib/remembered';
import { loadScope, resolveSelection } from '@/lib/queries/scope';
import { syncLagMinutes } from '@/lib/queries/sync';
import { lastReading } from '@/lib/queries/plant-load';
import { loadSpec } from '@/lib/dashboard/load';
import { currentBlock, istToday } from '@/lib/time';
import { href, one, type SP } from '@/lib/page-params';
import { Shell } from '@/components/shell/Shell';
import { ScopeBar } from '@/components/shell/ScopeBar';
import { Empty } from '@/components/ui/Empty';
import { ConsumptionSettlementCard } from '@/components/widgets/reports/ConsumptionSettlementCard';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Consumption & settlement' };

export default async function ConsumptionSettlementPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireUser('view_today');
  const sp = await searchParams;
  const today = istToday();

  const view = await withUser(user.id, async (q) => {
    const scope = await loadScope(q);
    const sel = resolveSelection(scope, { client: sp.client, plant: sp.plant }, await rememberedScope());
    const lag = await syncLagMinutes(q);
    if (!sel) return { scope, sel: null, lag } as const;
    const [loaded, dataTo] = await Promise.all([
      loadSpec(q, sel.client.client_id),
      lastReading(q, sel.plant.plant_id),
    ]);
    return { scope, sel, lag, loaded, dataTo } as const;
  });

  if (!view.sel) {
    return (
      <Shell user={user} page="settlement" liveBlock={currentBlock()} syncLag={view.lag} themeMode="light">
        <Empty title="No plants are assigned to your account yet" icon="factory">Ask your Joulewise contact to map your plants.</Empty>
      </Shell>
    );
  }

  const { sel, loaded, dataTo } = view;
  const dfrom = one(sp.dfrom);
  const dto = one(sp.dto);

  return (
    <Shell user={user} page="settlement" liveBlock={currentBlock()} syncLag={view.lag} themeMode={loaded.spec.theme.mode} dataTo={dataTo}>
      <ScopeBar
        scope={view.scope}
        client={sel.client}
        plant={sel.plant}
        denied={sel.denied}
        clientHref={(c) => href('/reports/consumption-settlement', { client: c.client_id, dfrom, dto })}
        plantHref={(p) => href('/reports/consumption-settlement', { client: sel.client.client_id, plant: p.plant_id, dfrom, dto })}
      />
      <ConsumptionSettlementCard
        userId={user.id}
        scope={view.scope}
        clientId={sel.client.client_id}
        plantId={sel.plant.plant_id}
        sp={sp}
        today={today}
        actionHref="/reports/consumption-settlement"
      />
    </Shell>
  );
}
