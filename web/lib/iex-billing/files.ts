// Where IEX billing keeps its files: each statement's Word file and PDF, and the Aayuda logo. Server only.
//
// By default the obligation FTP folder (OBLIGATION_FTP_URL, the same account the IEX obligation upload uses), under
// <root>/iex-billing/<plant>/<from>_<to>_<token>.{docx,pdf} and <root>/iex-billing/logo.png. LEDGER_FILE_DIR=/some/folder keeps them on this machine instead, for a local
// test copy, so testing never writes to the real FTP server. It is ignored on Vercel.
import 'server-only';
import { createReadStream } from 'node:fs';
import { mkdir, rename, stat, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { Readable } from 'node:stream';
import { obligationRoot } from '@/lib/obligation';
import { getObligationFile, obligationFtpConfigured, putObligationFile } from '@/lib/obligation-ftp';

const localDir = () => (process.env.VERCEL ? '' : (process.env.LEDGER_FILE_DIR ?? '').trim());

/** One of IEX billing's own files, under <root>/iex-billing/. */
function keyOk(key: string): boolean {
  if (!key || key.includes('\\') || key.split('/').includes('..') || path.normalize(key) !== key) return false;
  return key.startsWith(`${obligationRoot()}/iex-billing/`) && /\.(pdf|docx|png|jpg)$/.test(key);
}
export const statementKey = (plantId: number, from: string, to: string, token: string, ext: 'pdf' | 'docx') =>
  `${obligationRoot()}/iex-billing/${plantId}/${from}_${to}_${token}.${ext}`;
/** the one logo file; it holds a PNG or a JPEG, told apart by its bytes */
export const logoKey = () => `${obligationRoot()}/iex-billing/logo.png`;

export const billingFilesConfigured = () => Boolean(localDir()) || obligationFtpConfigured();
export const billingFilesWhere = () => (localDir() ? 'this machine (LEDGER_FILE_DIR)' : 'the obligation FTP folder');

function local(key: string): string {
  if (!keyOk(key)) throw new Error('bad file key');
  const dir = path.resolve(localDir()), full = path.resolve(dir, '.' + key);
  if (!full.startsWith(dir + path.sep)) throw new Error('bad file key');
  return full;
}

export async function putBillingFile(key: string, data: Uint8Array): Promise<void> {
  if (!keyOk(key)) throw new Error('bad file key');
  if (!localDir()) return putObligationFile(key, data);
  const full = local(key), tmp = `${full}.${randomBytes(6).toString('hex')}.part`;
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(tmp, data);
  await rename(tmp, full);
}

export async function getBillingFile(key: string): Promise<{ stream: ReadableStream; size: number | null }> {
  if (!keyOk(key)) throw new Error('bad file key');
  if (!localDir()) return getObligationFile(key);
  const full = local(key), s = await stat(full);
  return { stream: Readable.toWeb(createReadStream(full)) as ReadableStream, size: s.size };
}

/** The whole file, to check it against its hash before serving it. */
export async function readBillingFile(key: string, maxBytes: number): Promise<Uint8Array> {
  const { stream } = await getBillingFile(key);
  const chunks: Uint8Array[] = [];
  let n = 0;
  for await (const c of stream as unknown as AsyncIterable<Uint8Array>) {
    n += c.byteLength;
    if (n > maxBytes) throw new Error('file too large');
    chunks.push(c);
  }
  const out = new Uint8Array(n);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return out;
}
