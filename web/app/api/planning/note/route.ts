import { month, plantId, planningRoute, readBody } from '@/lib/planning-api';
import { strategyNote } from '@/lib/planning-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// Claude takes about 20 seconds, at most two minutes
export const maxDuration = 120;

/** POST {plant, month}: Claude writes the strategy note for the locked plan, kept with the lock. */
export const POST = planningRoute(async (user, req) => {
  const b = await readBody(req);
  return strategyNote(user, plantId(b.plant), month(b.month));
});
