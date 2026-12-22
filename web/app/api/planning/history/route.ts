import { plantId, planningRoute, readForm } from '@/lib/planning-api';
import { clearHistory, saveHistory } from '@/lib/planning-factory';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** POST multipart plant, unit, file: a factory's own monthly history. */
export const POST = planningRoute(async (user, req) => { const { form, file } = await readForm(req); return { rows: await saveHistory(user, plantId(form.get('plant')), form.get('unit'), file) }; });

/** DELETE ?plant= : back to the bills and the meter. The uploaded file is kept. */
export const DELETE = planningRoute(async (user, req) => { await clearHistory(user, plantId(new URL(req.url).searchParams.get('plant'))); return { ok: true }; });
