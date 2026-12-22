import { plantId, planningRoute, readBody } from '@/lib/planning-api';
import { saveLimits } from '@/lib/planning-factory';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** POST {plant, limits: {noc_mw, noc_valid_to, contract_kva}} */
export const POST = planningRoute(async (user, req) => { const b = await readBody(req); return { limit: await saveLimits(user, plantId(b.plant), b) }; });
