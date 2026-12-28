import { currentUser } from '@/lib/auth';
import { addMonths } from '@/lib/bill-month';
import { daysInMonth } from '@/lib/oa-timeline';
import { withUser } from '@/lib/db';
import { loadOaBuckets, loadOaScale, loadOaSeries, type OaScale } from '@/lib/queries/settlement';
import { loadGroupSeries } from '@/lib/queries/group';
import { isYmd, istToday } from '@/lib/time';
import { isDbId } from '@/lib/db-id';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const json = (status: number, body: unknown) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

// The shared scale reads every month, so it is kept for a few minutes per plant. Only the figures are kept, never who
// asked: the plant is still checked for visibility to the signed-in user before the kept figures are returned.
const SCALE_TTL_MS = 5 * 60 * 1000;
const scales = new Map<number, { at: number; scale: OaScale }>();

/**
 * GET /api/oa-buckets?plant=<id>&month=<YYYY-MM>  (or &day=<YYYY-MM-DD>, a day of the current month so far)
 * The Overview's OA buckets for one consumption month, or for one day of the current month: the month to date as it
 * stood on that day. The day slider calls it as it moves. &scale=1 returns the plant's shared height scale instead.
 * Access is decided by the database: the plant must be visible to the signed-in user (RLS), like the other plant reads.
 */
export async function GET(req: Request) {
  const user = await currentUser();
  if (!user) return json(401, { error: 'Sign in first.' });
  if (!user.permissions.has('view_today')) return json(403, { error: 'You do not have access to energy data.' });

  const sp = new URL(req.url).searchParams;
  const plantId = Number(sp.get('plant'));
  const month = sp.get('month') ?? '';
  const day = sp.get('day');
  const today = istToday();
  const current = today.slice(0, 7);

  // the group Overview's timeline: every listed plant's series, in the order asked (null for one the user can't see)
  if (sp.has('plants') && sp.get('series') === '1') {
    const ids = (sp.get('plants') ?? '').split(',').map(Number);
    const reqMonth = sp.get('month');
    if (!ids.length || ids.length > 50 || !ids.every(isDbId)
      || (reqMonth != null && (!/^\d{4}-(0[1-9]|1[0-2])$/.test(reqMonth) || reqMonth > addMonths(current, 1)))) {
      return json(400, { error: 'Bad request.' });
    }
    return json(200, { series: await loadGroupSeries(user.id, ids, reqMonth ?? undefined) });
  }

  if (!isDbId(plantId)) return json(400, { error: 'Bad request.' });

  if (sp.get('scale') === '1') {
    const scale = await withUser(user.id, async (q) => {
      const [plant] = await q<{ plant_id: number }>(`SELECT plant_id FROM plant WHERE plant_id = $1`, [plantId]);
      if (!plant) return null;
      const kept = scales.get(plantId);
      if (kept && Date.now() - kept.at < SCALE_TTL_MS) return kept.scale;
      const fresh = await loadOaScale(q, plantId);
      scales.set(plantId, { at: Date.now(), scale: fresh });
      return fresh;
    });
    if (!scale) return json(404, { error: 'No plant.' });
    return json(200, scale);
  }

  // the whole timeline's series: the slider works each step out from it, so it moves without a request per step
  if (sp.get('series') === '1') {
    const reqMonth = sp.get('month');
    const next = addMonths(current, 1);
    if (reqMonth != null && (!/^\d{4}-(0[1-9]|1[0-2])$/.test(reqMonth) || reqMonth > next)) {
      return json(400, { error: 'Bad request.' });
    }
    const series = await withUser(user.id, async (q) => {
      const [plant] = await q<{ plant_id: number }>(`SELECT plant_id FROM plant WHERE plant_id = $1`, [plantId]);
      if (!plant) return null;
      return loadOaSeries(q, plantId, reqMonth ?? undefined);
    });
    if (!series) return json(404, { error: 'No plant.' });
    return json(200, series);
  }

  // a day: any day of the current month (after today, the figures are as of today: no meter data yet); a month: any
  // month up to next month (next month's OA is the forecast)
  const next = addMonths(current, 1);
  const dayOk = day != null && isYmd(day) && day.slice(0, 7) === current
    && Number(day.slice(8)) >= 1 && Number(day.slice(8)) <= daysInMonth(current);
  const monthOk = day == null && /^\d{4}-(0[1-9]|1[0-2])$/.test(month) && month <= next;
  if (!dayOk && !monthOk) return json(400, { error: 'Bad request.' });

  const data = await withUser(user.id, async (q) => {
    const [plant] = await q<{ plant_id: number }>(`SELECT plant_id FROM plant WHERE plant_id = $1`, [plantId]);
    if (!plant) return null;                                   // not visible: same answer as missing
    // a day is the month to date as it stood on that day (the OA stock stays the whole month's)
    return dayOk ? loadOaBuckets(q, plantId, current, undefined, day!) : loadOaBuckets(q, plantId, month);
  });
  if (!data) return json(404, { error: 'No OA figures for this month yet.' });
  return json(200, data);
}
