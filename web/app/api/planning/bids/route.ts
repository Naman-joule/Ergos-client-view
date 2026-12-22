import { download, month, plantId, planningRoute, readBody } from '@/lib/planning-api';
import { issueBids } from '@/lib/planning-service';
import { PlanError } from '@/lib/planning/rules';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** POST {plant, month, format: csv | xlsx}: a locked plan's bid sheets. Every download is recorded. */
export const POST = planningRoute(async (user, req) => {
  const b = await readBody(req);
  if (b.format !== 'csv' && b.format !== 'xlsx') throw new PlanError('Pick CSV or Excel.');
  return download(await issueBids(user, plantId(b.plant), month(b.month), b.format));
});
