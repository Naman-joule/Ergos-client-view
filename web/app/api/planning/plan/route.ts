import { withUser } from '@/lib/db';
import { month, plantId, planningRoute, readBody } from '@/lib/planning-api';
import { cancelRevision, lockPlan, openPlan, planStatuses, revisePlan, savePlan, unlockPlan } from '@/lib/planning-service';
import { PlanError } from '@/lib/planning/rules';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** GET ?month= : every factory's plan status. With &plant= : that month's plan. */
export const GET = planningRoute(async (user, req) => {
  const p = new URL(req.url).searchParams, m = month(p.get('month'));
  return p.has('plant') ? openPlan(user, plantId(p.get('plant')), m) : { plants: await withUser(user.id, (q) => planStatuses(q, m)) };
});

const ACTIONS = { save: savePlan, lock: lockPlan, unlock: unlockPlan, revise: revisePlan, cancel: cancelRevision };
/** POST {action, plant, month, version, …}. `version` is the plan's as the page last saw it: a stale one is refused. */
export const POST = planningRoute(async (user, req) => {
  const b = await readBody(req), a = typeof b.action === 'string' && Object.hasOwn(ACTIONS, b.action) ? ACTIONS[b.action as keyof typeof ACTIONS] : null;
  if (!a) throw new PlanError('Unknown action.');
  return a(user, plantId(b.plant), month(b.month), b);
});
