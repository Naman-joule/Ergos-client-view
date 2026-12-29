import { currentUser } from '@/lib/auth';
import { withUser } from '@/lib/db';
import { annualWorkbook } from '@/lib/export';
import { loadAnnual } from '@/lib/queries/annual';
import { fyLabel, isFy, summariseYear } from '@/lib/annual';
import { isDbId } from '@/lib/db-id';
import { istToday } from '@/lib/time';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const text = (status: number, msg: string) =>
  new Response(msg, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
const safe = (s: string) => s.replace(/[^\w .-]+/g, ' ').replace(/\s+/g, ' ').trim();

/** GET /api/reports/annual?plant=<id>&fy=2026-27 : the annual summary as Excel (RLS-checked). Savings need view_savings. */
export async function GET(req: Request) {
  const user = await currentUser();
  if (!user) return text(401, 'Sign in to export data.');
  if (!user.permissions.has('view_billing')) return text(403, 'You do not have access to billing.');
  const sp = new URL(req.url).searchParams;
  const plantId = Number(sp.get('plant'));
  const fy = sp.get('fy');
  if (!isDbId(plantId) || !isFy(fy)) return text(400, 'Bad request.');
  const out = await withUser(user.id, async (q) => {
    const [plant] = await q<{ name: string; client: string | null }>(
      `SELECT p.name, c.name AS client FROM plant p LEFT JOIN client c ON c.client_id = p.client_id WHERE p.plant_id = $1`, [plantId]);
    if (!plant) return null;
    return { plant, bills: await loadAnnual(q, plantId, fy) };
  });
  if (!out) return text(404, 'Not found.');
  const now = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ');
  const summary = summariseYear(fy, out.bills, istToday());
  const buf = await annualWorkbook(summary, { plant: out.plant.name, client: out.plant.client ?? '', generatedAt: now, savings: user.permissions.has('view_savings') });
  const name = `${safe(out.plant.name)} Annual summary ${fyLabel(fy)}.xlsx`;
  return new Response(new Uint8Array(buf), {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
    },
  });
}
