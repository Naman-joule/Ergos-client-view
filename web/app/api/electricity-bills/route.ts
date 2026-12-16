import { currentUser } from '@/lib/auth';
import { withUser, withUserWrite } from '@/lib/db';
import { MAX_BILL_BYTES, billMonth, billPath, isBillPath, sniffBill } from '@/lib/electricity-bill';
import { billStore } from '@/lib/electricity-bill-ftp';
import { istToday } from '@/lib/time';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const json = (status: number, body: Record<string, unknown>) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const fail = (status: number, error: string, extra: Record<string, unknown> = {}) => json(status, { ok: false, error, ...extra });

/**
 * POST /api/electricity-bills   multipart: plant, month (YYYY-MM), file (PDF, JPEG or PNG)
 * Admins only. Adds the file to the plant's bill month (a month can hold several: the bill, a bundle, an annexure),
 * on the bills FTP server in the plant's own folder; the row records where. The same file twice is refused.
 */
export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return fail(401, 'Sign in again.');
  if (!user.permissions.has('admin_access')) return fail(403, 'Only admins can upload electricity bills.');
  if (!billStore.configured()) return fail(503, 'Uploads are not set up: ELECTRICITY_BILL_FTP_URL is missing on the server.');

  const len = Number(req.headers.get('content-length') ?? 0);
  if (len > MAX_BILL_BYTES + 64 * 1024) return fail(413, 'The file is too large (max 4 MB).');

  let form: FormData;
  try { form = await req.formData(); } catch { return fail(400, 'Bad upload.'); }
  const plantId = Number(form.get('plant'));
  const month = billMonth(form.get('month'), istToday());
  const file = form.get('file');
  if (!Number.isInteger(plantId) || plantId <= 0 || !(file instanceof File)) return fail(400, 'Bad upload.');
  if (!month) return fail(400, 'Pick the month the bill is for.');
  if (!file.size) return fail(400, 'The file is empty.');
  if (file.size > MAX_BILL_BYTES) return fail(413, 'The file is too large (max 4 MB).');
  const data = new Uint8Array(await file.arrayBuffer());
  const type = sniffBill(data);
  if (!type) return fail(415, 'Upload the bill as a PDF, JPEG or PNG.');
  const name = (file.name || `bill.${type.split('/')[1]}`).slice(0, 255);

  // as the signed-in user (RLS): the plant is visible; the month's files so far
  const check = await withUser(user.id, async (q) => {
    const [plant] = await q<{ name: string }>('SELECT name FROM plant WHERE plant_id = $1', [plantId]);
    const files = await q<{ seq: number; original_name: string; size_bytes: number }>(
      'SELECT seq, original_name, size_bytes FROM electricity_bill WHERE plant_id = $1 AND bill_month = $2', [plantId, `${month}-01`]);
    return { plant, files };
  });
  if (!check.plant) return fail(404, 'Plant not found.');
  if (check.files.some((f) => f.original_name === name && f.size_bytes === data.byteLength)) {
    return fail(409, `${name} is already uploaded for ${month}.`, { exists: true, month });
  }

  // reserve the next number first (the record), then store the file at its own path: two uploads to the same month
  // can never write to the same file. A failed transfer takes the record back.
  const seq = check.files.reduce((m, f) => Math.max(m, f.seq), 0) + 1;
  const target = billPath(plantId, check.plant.name, month, type, seq);
  let id: number;
  try {
    const [row] = await withUserWrite(user.id, (q) => q<{ id: number }>(
      `INSERT INTO electricity_bill (plant_id, bill_month, seq, file_path, original_name, content_type, size_bytes, uploaded_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, app_user_id()) RETURNING id::int AS id`,
      [plantId, `${month}-01`, seq, target, name, type, data.byteLength]));
    id = row!.id;
  } catch (e) {
    const clash = (e as { code?: string }).code === '23505';
    console.error('electricity bill: record failed:', (e as Error).message);
    return fail(clash ? 409 : 500, clash ? 'Another upload to this month finished at the same moment. Try again.' : 'The bill was not saved. Try again.');
  }
  try {
    await billStore.put(target, data);
  } catch (e) {
    console.error('electricity bill: upload failed:', (e as Error).message);
    await withUserWrite(user.id, (q) => q('DELETE FROM electricity_bill WHERE id = $1', [id])).catch(() => {});
    return fail(502, 'The bill server could not store the file. Try again in a minute.');
  }
  // the reader runs every 5 minutes and reads a month once its files are in (sync/bill_reader.py)
  return json(200, { ok: true, month, type, seq, read: 'queued', message: 'The bill is read within about 5 minutes.' });
}

/** DELETE /api/electricity-bills?id=<bill id>   Admins only: removes the record, then the file. */
export async function DELETE(req: Request) {
  const user = await currentUser();
  if (!user) return fail(401, 'Sign in again.');
  if (!user.permissions.has('admin_access')) return fail(403, 'Only admins can delete electricity bills.');
  const id = Number(new URL(req.url).searchParams.get('id'));
  if (!Number.isSafeInteger(id) || id <= 0) return fail(400, 'Bad request.');

  const [row] = await withUserWrite(user.id, (q) => q<{ plant_id: number; file_path: string }>(
    'DELETE FROM electricity_bill WHERE id = $1 RETURNING plant_id, file_path', [id]));
  if (!row) return fail(404, 'Not found.');
  if (billStore.configured() && isBillPath(row.file_path, row.plant_id)) {
    await billStore.remove(row.file_path).catch((e: Error) => console.error('electricity bill: file not removed:', e.message));
  }
  return json(200, { ok: true });
}
