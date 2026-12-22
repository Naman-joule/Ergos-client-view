import type { ReactNode } from 'react';
import { requireUser, type SessionUser } from '@/lib/auth';
import { withUser, type Query } from '@/lib/db';
import { one, type SP } from '@/lib/page-params';
import { rememberedScope } from '@/lib/remembered';
import { plannedPlants, planningReady } from '@/lib/queries/planning';
import { loadScope, resolveSelection } from '@/lib/queries/scope';
import { syncLagMinutes } from '@/lib/queries/sync';
import { currentBlock } from '@/lib/time';
import { Shell, type Page } from '@/components/shell/Shell';
import { scopeIcons, scopeOptions } from '@/components/shell/ScopeBar';
import { Empty } from '@/components/ui/Empty';
import { PlanningScope } from './PlanningScope';

type Plants = Awaited<ReturnType<typeof plannedPlants>>;
/** What a planning page works on: the chosen client's planned factories, and the chosen one of them. */
export interface PlanningAt { plants: Plants; plant: number; client: number; user: SessionUser }

/**
 * What every planning page does first: staff only, tables there, at least one factory to plan, and the client and
 * plant dropdowns (from ?client=&plant=, the older ?factory=, else the plant last viewed elsewhere in the app).
 */
export async function planningPage(page: Page, sp: SP, body: (q: Query, at: PlanningAt) => Promise<ReactNode>) {
  const user = await requireUser('manage_planning');
  const remembered = await rememberedScope();
  const { lag, main } = await withUser(user.id, async (q) => {
    const lag = await syncLagMinutes(q);
    if (!(await planningReady(q))) return { lag, main: <Empty title="Planning isn’t set up in the database yet" icon="calendar">Run db/migrations/026_planning.sql, then reload this page.</Empty> };
    const [planned, all] = await Promise.all([plannedPlants(q), loadScope(q)]);
    const ids = new Set(planned.map((p) => p.id)), plants = all.plants.filter((p) => ids.has(p.plant_id));
    const scope = { clients: all.clients.filter((c) => plants.some((p) => p.client_id === c.client_id)), plants };
    const sel = resolveSelection(scope, { client: one(sp.client), plant: one(sp.plant) ?? one(sp.factory) }, remembered);
    if (!sel) return { lag, main: <Empty title="None of your factories are planned here" icon="factory">Ask an admin to map you to one.</Empty> };
    const mine = planned.filter((p) => sel.plants.some((x) => x.plant_id === p.id)), opts = scopeOptions(scope, sel.client.client_id);
    return { lag, main: <>
      <PlanningScope clients={opts.clients} plants={opts.plants} clientId={sel.client.client_id} plantId={sel.plant.plant_id} denied={sel.denied} icons={scopeIcons()} />
      {await body(q, { plants: mine, plant: sel.plant.plant_id, client: sel.client.client_id, user })}
    </> };
  });
  return <Shell user={user} page={page} liveBlock={currentBlock()} syncLag={lag} themeMode="light">{main}</Shell>;
}
