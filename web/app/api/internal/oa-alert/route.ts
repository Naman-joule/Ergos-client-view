import { withUser } from '@/lib/db';
import { loadScope } from '@/lib/queries/scope';
import { loadOaSeries } from '@/lib/queries/settlement';
import { istToday } from '@/lib/time';
import { jsonError } from '@/lib/nl-service';
import { verifyServiceToken } from '@/lib/nl-bill-savings';
import { oaSeriesStep, type OaSeries } from '@/lib/oa-series';
import { unusedOaAlert } from '@/lib/oa-alert';
import { renderOaAlertMail, type OaAlertMail } from '@/lib/oa-alert-mail';
import { addMonths, monthLabel } from '@/lib/bill-month';
import { monthEnd } from '@/lib/month-period';
import { shortNames } from '@/lib/plant-names';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

/** The month-end warning is e-mailed from this day of the consumption month to its last day. */
export const MAIL_FROM_DAY = 15;

/**
 * POST /api/internal/oa-alert: called by the sync service (sync/oa_alert_mail.py) once a day, never the browser (no
 * session cookie; the middleware skips /api/internal/). Its token is signed with NL_SERVICE_SECRET, as for Ask Ergos.
 * The route runs as the token's user, so RLS decides which plants are in the group: every plant that user can see.
 * Returns {mail}: the group's warning as an email (subject, text, html), or null when there is nothing to send: before
 * the 15th, or when no plant holds OA that would lapse. The sender only mails what this returns.
 */
export async function POST(req: Request) {
  const claims = await verifyServiceToken(req.headers.get('authorization'));
  if (!claims) return jsonError(401, 'invalid service token');

  const today = istToday();
  const current = today.slice(0, 7);
  const end = monthEnd(current);
  if (Number(today.slice(8, 10)) < MAIL_FROM_DAY) return Response.json({ mail: null, reason: 'before the 15th' }, { headers: { 'Cache-Control': 'no-store' } });

  const built = await withUser(claims.userId, async (q) => {
    const [u] = await q<{ is_active: boolean; permissions: string[] }>('SELECT is_active, permissions FROM app_session_user()');
    if (!u?.is_active || !u.permissions.includes('view_today')) return null;
    return loadScope(q);
  });
  if (!built) return jsonError(403, 'no access to energy data');
  if (!built.plants.length) return Response.json({ mail: null, reason: 'no plants' }, { headers: { 'Cache-Control': 'no-store' } });

  // each plant's series, read on its own (as the group Overview reads them): a plant whose read fails is left out
  const series: (OaSeries | null)[] = [];
  for (const p of built.plants) {
    try {
      series.push(await withUser(claims.userId, (q) => loadOaSeries(q, p.plant_id)));
    } catch (e) {
      console.error(`oa-alert: plant ${p.plant_id}:`, e instanceof Error ? e.message : e);
      series.push(null);
    }
  }
  const names = shortNames(built.plants.map((p) => p.name));
  const plants = built.plants.map((_, i) => {
    const s = series[i];
    return { name: names[i] ?? built.plants[i]!.name, alert: s ? unusedOaAlert(oaSeriesStep(s, `day=${end}`), today, end) : null };
  });

  const clients = built.clients;
  const groupName = clients.length === 1 ? (clients[0]!.alias_name ?? clients[0]!.name) : 'All plants';
  const mail: OaAlertMail | null = renderOaAlertMail({
    groupName,
    thisMonth: current,
    nextMonth: monthLabel(addMonths(current, 1)),
    plants,
  });
  return Response.json({ mail, asOf: today }, { headers: { 'Cache-Control': 'no-store' } });
}
