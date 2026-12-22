import { currentUser } from '@/lib/auth';
import { withUser } from '@/lib/db';
import { isDbId } from '@/lib/db-id';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const text = (status: number, msg: string) =>
  new Response(msg, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });

/**
 * GET /api/electricity-bills/page?id=<bill id>&page=<n>
 * One page of a bill as a JPEG, rendered by the bill reader (electricity_bill_page, migration 022). The row must be
 * visible to the user (RLS: their plants), like the bill file itself.
 */
export async function GET(req: Request) {
  const user = await currentUser();
  if (!user) return text(401, 'Sign in to view bills.');
  if (!user.permissions.has('view_billing')) return text(403, 'You do not have access to bills.');
  const sp = new URL(req.url).searchParams;
  const id = Number(sp.get('id'));
  const page = Number(sp.get('page') ?? 1);
  if (!isDbId(id) || !Number.isSafeInteger(page) || page <= 0 || page > 10_000) return text(400, 'Bad request.');

  const [row] = await withUser(user.id, (q) => q<{ jpeg: Buffer }>(
    'SELECT jpeg FROM electricity_bill_page WHERE bill_id = $1 AND page = $2', [id, page]));
  if (!row) return text(404, 'Not found.');
  return new Response(new Uint8Array(row.jpeg), {
    headers: {
      'Content-Type': 'image/jpeg',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
