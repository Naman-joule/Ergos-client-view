// Read the amounts on uploaded IEX obligation reports into iex_obligation_amount (migration 014): for reports
// uploaded before the upload route stored them, or to read them again. Runs as the database owner, never from the app.
//
//   ADMIN_DATABASE_URL=postgresql://... OBLIGATION_FTP_URL=ftps://... npm run obligation-amounts -- [--plant 7] [--all]
//
// Without --all, only reports with no amounts yet. Each PDF is fetched from the report FTP server; a report whose
// charges don't add up to its total is listed and skipped.
import { parseArgs } from 'node:util';
import { Client } from 'basic-ftp';
import { getDocumentProxy } from 'unpdf';
import pg from 'pg';
import { OBLIGATION_AMOUNT_UPSERT, obligationAmountParams, parseObligationAmounts } from '../lib/obligation.ts';
import { obligationLines } from '../lib/obligation-lines.ts';

const { values } = parseArgs({ options: { plant: { type: 'string' }, all: { type: 'boolean', default: false } } });
const fail = (m: string): never => { console.error(m); process.exit(1); };
const dbUrl = process.env.ADMIN_DATABASE_URL ?? fail('ADMIN_DATABASE_URL is not set (owner connection)');
const ftpUrl = new URL(process.env.OBLIGATION_FTP_URL ?? fail('OBLIGATION_FTP_URL is not set'));
const plant = values.plant ? Number(values.plant) : null;
if (values.plant && !Number.isInteger(plant)) fail('--plant takes a plant id');

const db = new pg.Client({ connectionString: dbUrl, ssl: process.env.DATABASE_SSL === 'disable' ? false : { rejectUnauthorized: false } });
await db.connect();

const secure = ftpUrl.protocol === 'ftps:';
const ca = process.env.OBLIGATION_FTP_CA?.replace(/\\n/g, '\n');
let ftp: Client | null = null;
async function fetchPdf(file: string): Promise<Uint8Array> {
  for (let attempt = 0; ; attempt++) {
    try {
      if (!ftp || ftp.closed) {
        ftp = new Client(30_000);
        await ftp.access({ host: ftpUrl.hostname, port: Number(ftpUrl.port) || 21, user: decodeURIComponent(ftpUrl.username),
          password: decodeURIComponent(ftpUrl.password), secure, secureOptions: secure ? { servername: ftpUrl.hostname, ...(ca ? { ca } : {}) } : undefined });
      }
      const chunks: Buffer[] = [];
      const { PassThrough } = await import('node:stream');
      const sink = new PassThrough();
      sink.on('data', (c: Buffer) => chunks.push(c));
      await ftp.downloadTo(sink, file);
      return new Uint8Array(Buffer.concat(chunks));
    } catch (e) {
      ftp?.close(); ftp = null;
      if (attempt >= 3) throw e;
    }
  }
}

try {
  const { rows } = await db.query<{ id: number; plant_id: number; market: string; delivery_date: string; file_path: string }>(
    `SELECT r.id, r.plant_id, r.market, to_char(r.delivery_date, 'YYYY-MM-DD') AS delivery_date, r.file_path
       FROM iex_obligation_report r
      WHERE ($1::int IS NULL OR r.plant_id = $1)
        AND ($2 OR NOT EXISTS (SELECT 1 FROM iex_obligation_amount a WHERE a.report_id = r.id))
      ORDER BY r.plant_id, r.delivery_date, r.market`, [plant, values.all]);
  console.log(`${rows.length} report${rows.length === 1 ? '' : 's'} to read`);
  let ok = 0;
  for (const r of rows) {
    try {
      const pdf = await getDocumentProxy(await fetchPdf(r.file_path));
      const a = parseObligationAmounts(await obligationLines(pdf));
      await pdf.cleanup().catch(() => {});
      if ('error' in a) { console.log(`  skipped  plant ${r.plant_id} ${r.market} ${r.delivery_date}: ${a.error}`); continue; }
      await db.query(OBLIGATION_AMOUNT_UPSERT, obligationAmountParams(r.id, r.plant_id, r.market, r.delivery_date, a));
      ok++;
    } catch (e) {
      console.log(`  failed   plant ${r.plant_id} ${r.market} ${r.delivery_date}: ${(e as Error).message}`);
    }
  }
  console.log(`${ok} stored, ${rows.length - ok} not`);
} finally {
  (ftp as Client | null)?.close();
  await db.end();
}
