import { currentUser } from '@/lib/auth';
import { withUser } from '@/lib/db';
import { billingWorkbook } from '@/lib/export';
import { loadBilling, resolveBillingMonths } from '@/lib/queries/billing';
import { loadDiscomBill } from '@/lib/queries/bill-reading';
import { isDbId } from '@/lib/db-id';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const text = (status: number, msg: string) =>
  new Response(msg, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
const slug = (s: string) => s.replace(/[^\w]+/g, '_').replace(/^_|_$/g, '');

/** GET /api/export/billing?plant=<id>&months=3|6|12[&bill=YYYY-MM] : Excel with the DISCOM bill (when read), Monthly and Day-wise sheets (RLS-checked). */
export async function GET(req: Request) {
  const user = await currentUser();
  if (!user) return text(401, 'Sign in to export data.');
  if (!user.permissions.has('view_billing')) return text(403, 'You do not have access to billing.');
  const sp = new URL(req.url).searchParams;
  const plantId = Number(sp.get('plant'));
  if (!isDbId(plantId)) return text(400, 'Bad request.');
  const months = resolveBillingMonths(sp.get('months'));
  const bill = /^\d{4}-\d{2}$/.test(sp.get('bill') ?? '') ? sp.get('bill') : null;
  const out = await withUser(user.id, async (q) => {
    const [plant] = await q<{ name: string; client: string | null }>(
      `SELECT p.name, c.name AS client FROM plant p LEFT JOIN client c ON c.client_id = p.client_id WHERE p.plant_id = $1`, [plantId]);
    if (!plant) return null;
    const [data, discom] = await Promise.all([loadBilling(q, plantId, months), loadDiscomBill(q, plantId, bill)]);
    return { plant, data, discom };
  });
  if (!out) return text(404, 'Not found.');
  const now = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ');
  const buf = await billingWorkbook(out.data, { plant: out.plant.name, client: out.plant.client ?? '', from: out.data.from, to: out.data.to, generatedAt: now }, out.discom);
  return new Response(new Uint8Array(buf), {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${slug(out.plant.name)}_billing_${out.data.from.slice(0, 7)}_to_${out.data.to.slice(0, 7)}.xlsx"`,
      'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
    },
  });
}
