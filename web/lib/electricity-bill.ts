// Electricity bills: where each file goes on the FTP server, and what may be uploaded. No I/O here.
import path from 'node:path/posix';
import { slug } from './obligation.ts';

export const MAX_BILL_BYTES = 4 * 1024 * 1024;   // Vercel's request body limit is 4.5 MB

export const BILL_TYPES = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
} as const;
export type BillType = keyof typeof BILL_TYPES;

/** What the file is, from its first bytes (never from its name or the browser's say-so); null if not allowed. */
export function sniffBill(b: Uint8Array): BillType | null {
  if (b.length > 5 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 && b[4] === 0x2d) return 'application/pdf';   // %PDF-
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'image/png';
  return null;
}

/** A bill month as YYYY-MM, between 2015-01 and next month; null otherwise. */
export function billMonth(v: unknown, today: string): string | null {
  const s = String(v ?? '');
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(s)) return null;
  const [y, m] = today.split('-').map(Number) as [number, number];
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  return s >= '2015-01' && s <= next ? s : null;
}

/** Root folder on the FTP server (always absolute, no trailing slash; '' for the account's own top folder). */
export function billRoot(env: NodeJS.ProcessEnv = process.env): string {
  const r = (env.ELECTRICITY_BILL_FTP_ROOT ?? '/').trim().replace(/\\/g, '/');
  return path.normalize('/' + r.replace(/^\/+/, '')).replace(/\/+$/, '');
}

/** <root>/<plant id>-<plant slug>/<YYYY>/<plant slug>_<YYYY-MM>[_<n>].<ext>: file n of the month (1 has no suffix) */
export function billPath(plantId: number, plantName: string, month: string, type: BillType, seq = 1, env: NodeJS.ProcessEnv = process.env): string {
  if (!/^\d{4}-\d{2}$/.test(month) || !Number.isInteger(plantId) || plantId <= 0 || !Number.isInteger(seq) || seq < 1) throw new Error('bad bill');
  const s = slug(plantName);
  return `${billRoot(env)}/${plantId}-${s}/${month.slice(0, 4)}/${s}_${month}${seq > 1 ? `_${seq}` : ''}.${BILL_TYPES[type]}`;
}

/** A stored path is servable only if it sits under the root, in its plant's folder, and doesn't climb out. */
export function isBillPath(p: string, plantId: number, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!p || p.includes('\\') || p.split('/').includes('..')) return false;
  return path.normalize(p) === p && p.startsWith(`${billRoot(env)}/${plantId}-`) && /\.(pdf|jpg|png)$/.test(p);
}

/** File name to hand the browser: "<Plant>_electricity_bill_<YYYY-MM>[_<n>].<ext>". */
export function billFileName(plantName: string, month: string, type: BillType, seq = 1): string {
  return `${plantName.replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '') || 'plant'}_electricity_bill_${month}${seq > 1 ? `_${seq}` : ''}.${BILL_TYPES[type]}`;
}
