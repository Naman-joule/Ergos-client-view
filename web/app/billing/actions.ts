'use server';
import { revalidatePath } from 'next/cache';
import { currentUser } from '@/lib/auth';
import { withUserWrite } from '@/lib/db';
import { HEADER_FIELDS, TOD_COLS } from '@/lib/queries/bill-reading';

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** A form number: empty → null; anything else must be a finite number. */
function value(form: FormData, key: string): number | null {
  const raw = String(form.get(key) ?? '').trim().replace(/,/g, '');
  if (raw === '') return null;
  const v = Number(raw);
  if (!Number.isFinite(v)) throw new Error(`${key} is not a number`);
  return v;
}

/**
 * Admin: save corrected figures for a plant's bill reading (migration 020). The reading becomes 'corrected', so the
 * bill reader leaves it alone; its arithmetic checks are cleared, since they were for the figures as read.
 * RLS allows the update only for admins with access to the plant.
 */
export async function saveBillReading(plantId: number, form: FormData): Promise<void> {
  const user = await currentUser();
  if (!user || !user.permissions.has('admin_access')) throw new Error('Only Joulewise admins can correct bill figures.');
  const month = String(form.get('month') ?? '');
  if (!Number.isInteger(plantId) || !MONTH.test(month)) throw new Error('Bad request');

  const header = HEADER_FIELDS.map((f) => value(form, `h.${f}`));
  const tods = new Set<number>();
  for (const k of form.keys()) {
    const m = /^t\.(\d)\./.exec(k);
    if (m) tods.add(Number(m[1]));
  }

  await withUserWrite(user.id, async (q) => {
    const sets = HEADER_FIELDS.map((f, i) => `${f} = $${i + 3}`).join(', ');
    const n = HEADER_FIELDS.length;
    const rows = await q<{ ok: number }>(
      `UPDATE electricity_bill_reading SET ${sets}, status = 'corrected', checks = '[]',
              corrected_by = $${n + 3}, corrected_at = now()
        WHERE plant_id = $1 AND consumption_month = ($2 || '-01')::date RETURNING 1 AS ok`,
      [plantId, month, ...header, user.id]);
    if (!rows.length) throw new Error('No reading for that bill, or you can’t correct it.');
    for (const tod of tods) {
      const vals = TOD_COLS.map((c) => (c === 'hours' ? String(form.get(`t.${tod}.hours`) ?? '').trim().slice(0, 20) || null : value(form, `t.${tod}.${c}`)));
      await q(
        `UPDATE electricity_bill_reading_tod SET ${TOD_COLS.map((c, i) => `${c} = $${i + 4}`).join(', ')}
          WHERE plant_id = $1 AND consumption_month = ($2 || '-01')::date AND tod = $3`,
        [plantId, month, tod, ...vals]);
    }
  });
  revalidatePath('/billing');
  revalidatePath('/savings-bill');
}
