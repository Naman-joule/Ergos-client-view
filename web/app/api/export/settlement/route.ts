import { currentUser } from '@/lib/auth';
import { withUser } from '@/lib/db';
import { settlementWorkbook } from '@/lib/export';
import { resolveBillMonth } from '@/lib/bill-month';
import { loadExcessHistory, loadSettlement } from '@/lib/queries/settlement';
import { istToday } from '@/lib/time';
import { isDbId } from '@/lib/db-id';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const text = (status: number, msg: string) =>
  new Response(msg, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
const slug = (s: string) => s.replace(/[^\w]+/g, '_').replace(/^_|_$/g, '');

/**
 * GET /api/export/settlement?plant=<id>&bill=<YYYY-MM>
 * Excel workbook of the Energy page's Settlement tab: By ToD window, By time period, Block-wise consumption and Bills with excess.
 * Access is decided by the database: the plant must be visible to the signed-in user (RLS).
 */
export async function GET(req: Request) {
  const user = await currentUser();
  if (!user) return text(401, 'Sign in to export data.');
  if (!user.permissions.has('view_today')) return text(403, 'You do not have access to energy data.');

  const sp = Object.fromEntries(new URL(req.url).searchParams);
  const plantId = Number(sp.plant);
  if (!isDbId(plantId)) return text(400, 'Bad request.');
  const bm = resolveBillMonth({ bill: sp.bill }, istToday());          // never later than this month's bill

  const out = await withUser(user.id, async (q) => {
    const [plant] = await q<{ name: string; client: string | null }>(
      `SELECT p.name, c.name AS client FROM plant p LEFT JOIN client c ON c.client_id = p.client_id WHERE p.plant_id = $1`, [plantId]);
    if (!plant) return null;                                           // not visible: same answer as missing
    const data = await loadSettlement(q, plantId, bm);
    return { plant, data, history: data ? await loadExcessHistory(q, plantId) : [] };
  });
  if (!out) return text(404, 'Not found.');
  if (!out.data) return text(404, `No UPSLDC energy account for the ${bm.bill} bill's OA month yet.`);

  const now = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ');
  const buf = await settlementWorkbook(out.data, out.history, { plant: out.plant.name, client: out.plant.client ?? '', generatedAt: now });
  return new Response(new Uint8Array(buf), {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${slug(out.plant.name)}_settlement_${bm.bill}.xlsx"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
