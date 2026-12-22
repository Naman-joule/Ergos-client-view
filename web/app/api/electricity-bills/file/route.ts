import { currentUser } from '@/lib/auth';
import { withUser } from '@/lib/db';
import { billFileName, isBillPath, type BillType } from '@/lib/electricity-bill';
import { billStore } from '@/lib/electricity-bill-ftp';
import { isDbId } from '@/lib/db-id';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const text = (status: number, msg: string) =>
  new Response(msg, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });

/**
 * GET /api/electricity-bills/file?id=<bill id>[&download=1]
 * Streams one bill. The row must be visible to the user (RLS: their plants); the file path comes from that row,
 * never from the request, and must sit in that plant's folder.
 */
export async function GET(req: Request) {
  const user = await currentUser();
  if (!user) return text(401, 'Sign in to view bills.');
  if (!user.permissions.has('view_billing')) return text(403, 'You do not have access to bills.');
  const sp = new URL(req.url).searchParams;
  const id = Number(sp.get('id'));
  if (!isDbId(id)) return text(400, 'Bad request.');

  const [row] = await withUser(user.id, (q) => q<{ plant_id: number; seq: number; file_path: string; content_type: BillType; month: string; plant: string }>(
    `SELECT b.plant_id, b.seq, b.file_path, b.content_type, to_char(b.bill_month, 'YYYY-MM') AS month, p.name AS plant
       FROM electricity_bill b JOIN plant p ON p.plant_id = b.plant_id WHERE b.id = $1`, [id]));
  if (!row || !isBillPath(row.file_path, row.plant_id)) return text(404, 'Not found.');
  if (!billStore.configured()) return text(503, 'Bill storage is not set up on the server.');

  try {
    const { stream, size } = await billStore.get(row.file_path);
    const name = billFileName(row.plant, row.month, row.content_type, row.seq);
    const disp = sp.get('download') === '1' ? 'attachment' : 'inline';
    return new Response(stream, {
      headers: {
        'Content-Type': row.content_type,
        'Content-Disposition': `${disp}; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`,
        ...(size != null ? { 'Content-Length': String(size) } : {}),
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (e) {
    console.error('electricity bill: ftp error:', (e as Error).message);
    return text(502, 'The bill server could not be reached, or the file is missing. Try again in a minute.');
  }
}
