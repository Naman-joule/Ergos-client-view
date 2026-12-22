import { plantId, planningRoute, readBody } from '@/lib/planning-api';
import { saveSeason, seasonPlant } from '@/lib/planning-factory';
import { PlanError } from '@/lib/planning/rules';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** GET ?plant=&year= : a factory's Normal month, its history's pattern and its saved levels. */
export const GET = planningRoute(async (user, req) => {
  const p = new URL(req.url).searchParams, y = p.get('year') ?? '';
  if (!/^20[23]\d$/.test(y)) throw new PlanError('Pick a year.');
  return seasonPlant(user, plantId(p.get('plant')), Number(y));
});

/** POST {year, plants: [{id, choices, was}]} */
export const POST = planningRoute(async (user, req) => ({ saved: await saveSeason(user, await readBody(req)), by: user.name }));
