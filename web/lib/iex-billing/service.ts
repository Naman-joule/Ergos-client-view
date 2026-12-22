// IEX billing on the server: what the page shows; making, cancelling and serving a statement; emailing it.
//
// A statement covers every traded day (date and market) of the plant in a range that isn't on a statement yet. Each day's
// report is fetched from IEX's API as JSON (IEX gives no PDF) and printed in IEX's layout as an annexure; its total must
// equal the synced copy in iex_dor_day (the database checks each day against it too). If IEX fails for any day, nothing
// is made. A statement's files are a Word statement (the daily table) and one PDF of the annexures. Aayuda Energy
// Ventures LLP issues everything; the client's name and site are per plant (BILLING_PLANTS in calc.ts).
// IEX_BILLING_SYNCED_COPY=1 (a local test copy without IEX keys only; ignored on Vercel) prints the days from the synced
// copy instead, and the files say TEST.
import 'server-only';
import { createHash, randomBytes } from 'node:crypto';
import { PDFDocument } from 'pdf-lib';
import type { SessionUser } from '@/lib/auth';
import { withUser, withUserWrite, type Query } from '@/lib/db';
import { istToday } from '@/lib/time';
import { advanceSuggestion, BILLING_PLANTS, byDateMarket, daysIn, ISSUER, periodText, statementRows, statementTotals, type TradedDay } from './calc.ts';
import { statementDocx } from './docx/statement.ts';
import { fetchDay, iexConfigured, marketCode, type ReportDay, type Signatory } from './dor.ts';
import { emailHtml, emailSubject, readAddresses, type EmailInput } from './email.ts';
import { BillingError, fromDb } from './errors.ts';
import { billingFilesConfigured, logoKey, putBillingFile, readBillingFile, statementKey } from './files.ts';
import { mailFrom, mailMode, sendMail } from './mailer.ts';
import { readRupees, type Paise } from './money.ts';
import { dayPdf } from './pdf/day.ts';
import { imageKind, mergePdfs } from './pdf/kit.ts';
import { walletOf } from './wallet.ts';

export { BILLING_PLANTS };
const MAX_DAYS = 62;
const MAX_FILE = 40 * 1024 * 1024;
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const syncedCopyAllowed = () => process.env.IEX_BILLING_SYNCED_COPY === '1' && !process.env.VERCEL;
export const dayReportsReady = () => iexConfigured() || syncedCopyAllowed();

const ISO = /^\d{4}-\d{2}-\d{2}$/;
export const isIso = (v: unknown): v is string => typeof v === 'string' && ISO.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));

export interface PlantOption { id: number; name: string; client: string; site: string; portfolio: string | null }
export interface StatementItem {
  id: number; from: string; to: string; days: number; kwh: number; amount: Paise; pages: number;
  createdBy: string | null; createdAt: string; cancelled: null | { at: string; by: string | null; reason: string };
  /** receipts recorded in the wallet against this statement */
  paid: Paise;
  emails: number; lastEmail: null | { at: string; to: string[] };
}
export interface EmailItem {
  id: number; statementId: number | null; period: string | null; to: string[]; cc: string[]; subject: string;
  createdBy: string | null; createdAt: string; sentAt: string | null; error: string | null;
}

export async function billingReady(q: Query): Promise<boolean> {
  const [r] = await q<{ ok: boolean }>(`SELECT to_regclass('public.iex_billing_email') IS NOT NULL AS ok`);
  return Boolean(r?.ok);
}

/** The plants this user can bill: switched on, and visible to them. */
export async function billingPlants(q: Query): Promise<PlantOption[]> {
  const rows = await q<{ id: number; name: string; portfolio: string | null }>(
    `SELECT p.plant_id AS id, p.name,
            (SELECT min(m.portfolio_id) FROM plant_market_mapping m WHERE m.plant_id = p.plant_id AND m.is_active) AS portfolio
       FROM plant p WHERE p.plant_id = ANY($1::int[]) AND p.plant_id IN (SELECT app_accessible_plant_ids())`, [[...BILLING_PLANTS.keys()]]);
  return rows.map((r) => ({ ...r, ...BILLING_PLANTS.get(r.id)! })).sort((a, b) => a.site.localeCompare(b.site));
}

export async function people(q: Query, ids: number[]): Promise<Map<number, string>> {
  const clean = [...new Set(ids.filter((x) => Number.isInteger(x) && x > 0))];
  if (!clean.length) return new Map();
  const rows = await q<{ id: number; name: string }>(`SELECT id, name FROM iex_billing_people($1::int[])`, [clean]);
  return new Map(rows.map((r) => [r.id, r.name]));
}

export const p2 = (v: string | number) => Math.round(Number(v) * 100);
const rupees = (p: Paise) => (p / 100).toFixed(2);
const at = (col: string) => `to_char(${col} AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY, HH24:MI')`;
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

/** The plant's traded days (date and market) in a range, with the statement each is on, if any. */
export async function tradedDays(q: Query, plantId: number, from: string, to: string): Promise<TradedDay[]> {
  const rows = await q<{ date: string; market: string; mwh: string; amount: string; sid: number | null }>(
    `SELECT to_char(d.delivery_date, 'YYYY-MM-DD') AS date, d.market, d.traded_mwh AS mwh, d.total_rs AS amount, sd.statement_id AS sid
       FROM iex_dor_day d
       LEFT JOIN iex_statement_day sd ON sd.live AND sd.plant_id = d.plant_id AND sd.market = d.market AND sd.delivery_date = d.delivery_date
      WHERE d.plant_id = $1 AND d.delivery_date BETWEEN $2 AND $3 AND (d.total_rs <> 0 OR d.traded_mwh <> 0)`, [plantId, from, to]);
  return rows.map((r) => ({ date: r.date, market: r.market, mwh: Number(r.mwh), amount: p2(r.amount), statementId: r.sid == null ? null : Number(r.sid) }))
    .sort(byDateMarket);
}

export async function statementsOf(q: Query, plantId: number): Promise<StatementItem[]> {
  const rows = await q<Record<string, unknown>>(
    `SELECT s.id, to_char(s.period_from, 'YYYY-MM-DD') AS f, to_char(s.period_to, 'YYYY-MM-DD') AS t, s.days, s.mwh, s.amount, s.pdf_pages,
            s.created_by, ${at('s.created_at')} AS created, s.cancelled_by, ${at('s.cancelled_at')} AS cancelled, s.cancel_reason,
            (SELECT coalesce(sum(w.amount), 0) FROM iex_wallet_entry w WHERE w.statement_id = s.id AND w.voided_at IS NULL) AS paid,
            (SELECT count(*) FROM iex_billing_email e WHERE e.statement_id = s.id AND e.sent_at IS NOT NULL) AS emails,
            (SELECT json_build_object('at', ${at('e.sent_at')}, 'to', e.to_addrs) FROM iex_billing_email e
              WHERE e.statement_id = s.id AND e.sent_at IS NOT NULL ORDER BY e.sent_at DESC LIMIT 1) AS last
       FROM iex_statement s WHERE s.plant_id = $1 ORDER BY s.period_from DESC, s.id DESC LIMIT 200`, [plantId]);
  const names = await people(q, rows.flatMap((r) => [Number(r.created_by), Number(r.cancelled_by)]));
  return rows.map((r) => ({
    id: Number(r.id), from: String(r.f), to: String(r.t), days: Number(r.days), kwh: Math.round(Number(r.mwh) * 1_000_000) / 1000, amount: p2(String(r.amount)),
    pages: Number(r.pdf_pages), createdBy: names.get(Number(r.created_by)) ?? null, createdAt: String(r.created),
    cancelled: r.cancelled ? { at: String(r.cancelled), by: names.get(Number(r.cancelled_by)) ?? null, reason: String(r.cancel_reason) } : null,
    paid: p2(String(r.paid)), emails: Number(r.emails), lastEmail: (r.last as { at: string; to: string[] } | null) ?? null,
  }));
}

export async function emailsOf(q: Query, plantId: number): Promise<EmailItem[]> {
  const rows = await q<Record<string, unknown>>(
    `SELECT e.id, e.statement_id, to_char(s.period_from, 'YYYY-MM-DD') AS f, to_char(s.period_to, 'YYYY-MM-DD') AS t, e.to_addrs, e.cc_addrs, e.subject,
            e.created_by, ${at('e.created_at')} AS created, ${at('e.sent_at')} AS sent, e.error
       FROM iex_billing_email e LEFT JOIN iex_statement s ON s.id = e.statement_id
      WHERE e.plant_id = $1 ORDER BY e.created_at DESC, e.id DESC LIMIT 100`, [plantId]);
  const names = await people(q, rows.map((r) => Number(r.created_by)));
  return rows.map((r) => ({
    id: Number(r.id), statementId: r.statement_id == null ? null : Number(r.statement_id), period: r.f ? periodText(String(r.f), String(r.t), true) : null,
    to: r.to_addrs as string[], cc: r.cc_addrs as string[], subject: String(r.subject), createdBy: names.get(Number(r.created_by)) ?? null,
    createdAt: String(r.created), sentAt: (r.sent as string | null) ?? null, error: (r.error as string | null) ?? null,
  }));
}

/** Who the plant's last sent email went to, to start the next one with. */
export async function lastRecipients(q: Query, plantId: number): Promise<{ to: string[]; cc: string[]; greeting: string } | null> {
  const [r] = await q<{ to_addrs: string[]; cc_addrs: string[]; greeting: string }>(
    `SELECT to_addrs, cc_addrs, greeting FROM iex_billing_email WHERE plant_id = $1 AND sent_at IS NOT NULL ORDER BY sent_at DESC LIMIT 1`, [plantId]);
  return r ? { to: r.to_addrs, cc: r.cc_addrs, greeting: r.greeting } : null;
}

/** The latest day IEX's report is synced for. */
export async function latestSynced(q: Query, plantId: number): Promise<string | null> {
  const [r] = await q<{ d: string | null }>(`SELECT to_char(max(delivery_date), 'YYYY-MM-DD') AS d FROM iex_dor_day WHERE plant_id = $1`, [plantId]);
  return r?.d ?? null;
}

/** The funding suggested for days to come: the average of the last 30 traded dates × the days. */
export async function advanceFor(q: Query, plantId: number, from: string, to: string) {
  const hist = await q<{ date: string; amount: string }>(
    `SELECT to_char(delivery_date, 'YYYY-MM-DD') AS date, sum(total_rs) AS amount FROM iex_dor_day
      WHERE plant_id = $1 AND delivery_date < $2 AND (total_rs <> 0 OR traded_mwh <> 0)
      GROUP BY delivery_date ORDER BY delivery_date DESC LIMIT 30`, [plantId, istToday()]);
  return advanceSuggestion(hist.map((h) => ({ date: h.date, amount: p2(h.amount) })), daysIn(from, to));
}

// ---------------------------------------------------------------------------------------------------------------- the logo

export interface Logo { data: Uint8Array; type: 'png' | 'jpg'; width: number; height: number }
let logoCache: { at: number; logo: Logo | null } | null = null;

/** PNG or JPEG size in pixels, or null. */
export function imageSize(b: Uint8Array): { width: number; height: number } | null {
  const kind = imageKind(b);
  if (kind === 'png' && b.length > 24) {
    const u32 = (i: number) => ((b[i]! << 24) | (b[i + 1]! << 16) | (b[i + 2]! << 8) | b[i + 3]!) >>> 0;
    return { width: u32(16), height: u32(20) };
  }
  if (kind === 'jpg') {
    let i = 2;
    while (i + 9 < b.length && b[i] === 0xff) {
      const m = b[i + 1]!, len = (b[i + 2]! << 8) | b[i + 3]!;
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { height: (b[i + 5]! << 8) | b[i + 6]!, width: (b[i + 7]! << 8) | b[i + 8]! };
      i += 2 + len;
    }
  }
  return null;
}

/** Aayuda's logo, as uploaded on the page (kept in the file store). Null if there is none yet. */
export async function getLogo(): Promise<Logo | null> {
  if (logoCache && Date.now() - logoCache.at < 5 * 60_000) return logoCache.logo;
  let logo: Logo | null = null;
  try {
    const data = await readBillingFile(logoKey(), 3 * 1024 * 1024);
    const type = imageKind(data), size = imageSize(data);
    if ((type === 'png' || type === 'jpg') && size) logo = { data, type, ...size };
  } catch { /* none uploaded */ }
  logoCache = { at: Date.now(), logo };
  return logo;
}

export async function saveLogo(user: SessionUser, data: Uint8Array) {
  const type = imageKind(data);
  if (type !== 'png' && type !== 'jpg') throw new BillingError('The logo must be a PNG or JPEG image.');
  if (data.byteLength > 2 * 1024 * 1024) throw new BillingError('The logo is over 2 MB.', 413);
  if (!imageSize(data)) throw new BillingError('That image can’t be read.');
  if (!billingFilesConfigured()) throw new BillingError('No file store is set up on this server.', 503);
  const ok = await withUser(user.id, async (q) => (await q<{ ok: boolean }>(`SELECT app_has_permission('iex_billing_make') AS ok`))[0]?.ok);
  if (!ok) throw new BillingError('Only an admin can change the logo.', 403);
  await putBillingFile(logoKey(), data);
  logoCache = null;
}

// ---------------------------------------------------------------------------------------------------------------- making

interface DayReport { date: string; market: string; day: ReportDay; signatory: Signatory | null; source: 'IEX data' | 'synced copy' }

/** Runs `fn` over the items, `n` at a time, in order. */
async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]!); }
  }));
  return out;
}

/** The synced copy of one day, as a report (signs as IEX prints them: a minus is money paid). Local test copy only. */
async function syncedDay(q: Query, plantId: number, market: string, date: string): Promise<ReportDay> {
  const [d] = await q<Record<string, string>>(`SELECT * FROM iex_dor_day WHERE plant_id = $1 AND market = $2 AND delivery_date = $3`, [plantId, market, date]);
  if (!d) throw new BillingError(`${market} ${date} is not in the synced copy.`);
  const blocks = await q<{ n: number; buy: string; sell: string; rate: string | null; brs: string; srs: string }>(
    `SELECT block_no AS n, buy_mw AS buy, sell_mw AS sell, rate_rs_mwh AS rate, buy_rs AS brs, sell_rs AS srs FROM iex_dor_block
      WHERE plant_id = $1 AND market = $2 AND delivery_date = $3 ORDER BY block_no`, [plantId, market, date]);
  const neg = (v: string | undefined) => -Number(v ?? 0) + 0;
  const hhmm = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  return {
    date, market, entityId: null, entityName: null, portfolioId: d.portfolio_id ?? null, portfolioName: null,
    buyMwh: Number(d.buy_mwh), sellMwh: Number(d.sell_mwh), fundsPayinPayout: neg(d.energy_rs),
    charges: [['NLDC Application Fees', d.nldc_application_rs], ['CTU Transmission Charges', d.ctu_rs], ['NLDC Scheduling & Operating Charges', d.nldc_scheduling_rs],
      ['STU Transmission Charges', d.stu_rs], ['Distribution Charges', d.distribution_rs], ['Any other Charges', d.other_rs],
      ['SLDC Scheduling and Operating Charges', d.sldc_rs]].map(([label, v]) => ({ label: label!, value: neg(v) })),
    fees: neg(d.fees_rs), gst: [{ label: 'GST (all heads)', value: neg(d.gst_rs) }], total: neg(d.total_rs),
    remarks: ['Printed from ergOS’s synced copy of IEX’s report, for testing. Not IEX’s document.'],
    // the synced copy keeps traded blocks only; IEX's report lists all 96
    blocks: Array.from({ length: 96 }, (_, i) => {
      const b = blocks.find((x) => Number(x.n) === i + 1);
      return { period: `${hhmm(i * 15)} - ${hhmm((i + 1) * 15)}`, qtyMw: b ? Number(b.buy) - Number(b.sell) : 0, rate: b ? Number(b.rate ?? 0) : 0,
        amount: b ? Number(b.srs) - Number(b.brs) : 0 };
    }),
  };
}

/** Each day's report, from IEX; refused whole if any day fails or IEX's total no longer matches the synced copy. */
async function dayReports(userId: number, plantId: number, portfolio: string, days: { date: string; market: string; amount: Paise }[]): Promise<DayReport[]> {
  if (!iexConfigured()) {
    if (!syncedCopyAllowed()) throw new BillingError('The IEX API login isn’t set up on this server, so the day reports can’t be fetched.', 503);
    return withUser(userId, async (q) => {
      const out: DayReport[] = [];
      for (const d of days) out.push({ date: d.date, market: d.market, day: await syncedDay(q, plantId, d.market, d.date), signatory: null, source: 'synced copy' });
      return out;
    });
  }
  const failed: string[] = [];
  const out = await pool(days, 4, async (d): Promise<DayReport | null> => {
    const code = marketCode(d.market);
    if (code == null) { failed.push(`${d.market} ${d.date} (market unknown)`); return null; }
    try {
      const json = await fetchDay(portfolio, code, d.market, d.date);
      if (!json) { failed.push(`${d.market} ${d.date} (IEX has no report)`); return null; }
      const iexPaid = Math.round(-json.day.total * 100);
      if (iexPaid !== d.amount) { failed.push(`${d.market} ${d.date} (IEX now shows ₹${(iexPaid / 100).toFixed(2)}, the synced copy ₹${(d.amount / 100).toFixed(2)}; let the sync catch up)`); return null; }
      return { date: d.date, market: d.market, day: json.day, signatory: json.signatory as Signatory | null, source: 'IEX data' };
    } catch (e) {
      failed.push(`${d.market} ${d.date} (${(e as Error).message.replace(/\.$/, '')})`);
      return null;
    }
  });
  if (failed.length) throw new BillingError(`Nothing was made. IEX's report failed for ${failed.slice(0, 5).join('; ')}${failed.length > 5 ? ` and ${failed.length - 5} more` : ''}.`, 502);
  return out as DayReport[];
}

async function plantFor(q: Query, plantId: number): Promise<PlantOption> {
  if (!BILLING_PLANTS.has(plantId)) throw new BillingError('IEX billing isn’t switched on for this plant.', 404);
  const plant = (await billingPlants(q)).find((p) => p.id === plantId);
  if (!plant) throw new BillingError('You can’t see this plant.', 404);
  return plant;
}

/** Make a statement of the plant's traded days from–to not on a statement yet: the Word statement and the PDF of IEX's reports. */
export async function makeStatement(user: SessionUser, plantId: number, from: string, to: string): Promise<{ id: number }> {
  if (!isIso(from) || !isIso(to) || to < from) throw new BillingError('Pick a from and a to date.');
  if (to >= istToday()) throw new BillingError('Only days already traded go on a statement: end the range before today.');
  if (daysIn(from, to) > MAX_DAYS) throw new BillingError(`At most ${MAX_DAYS} days in one statement.`);
  if (!billingFilesConfigured()) throw new BillingError('No file store is set up on this server, so the files can’t be kept.', 503);
  // read first, outside any transaction: IEX calls take a while
  const pre = await withUser(user.id, async (q) => {
    const plant = await plantFor(q, plantId);
    const days = (await tradedDays(q, plantId, from, to)).filter((d) => d.statementId == null);
    return { plant, days };
  });
  if (!pre.days.length) throw new BillingError('There are no traded days in that range that aren’t on a statement already.', 409);
  if (!pre.plant.portfolio) throw new BillingError('The plant’s IEX portfolio is not mapped.');
  const reports = await dayReports(user.id, plantId, pre.plant.portfolio, pre.days);
  // IEX writes the date as 02-Oct-2026; the row takes ours (ISO)
  const rows = statementRows(reports.map((r) => ({ ...r.day, date: r.date })));
  const totals = statementTotals(rows);
  if (totals.total !== pre.days.reduce((s, d) => s + d.amount, 0)) throw new BillingError('The statement doesn’t add up to IEX’s daily totals; nothing was made.', 409);
  const synced = reports.some((r) => r.source === 'synced copy');
  const first = pre.days[0]!.date, last = pre.days[pre.days.length - 1]!.date;
  const label = `${pre.plant.client} · ${pre.plant.site}`;

  const pages = await Promise.all(reports.map((r, i) => dayPdf(r.day, r.signatory, label, r.source, i + 1)));
  const pdf = await mergePdfs(pages.map((p, i) => ({ name: `Annexure ${i + 1}`, data: p })), `IEX Daily Obligation Reports – ${label} – ${periodText(first, last)}`, ISSUER);
  const pdfPages = (await PDFDocument.load(pdf, { updateMetadata: false })).getPageCount();
  const docx = await statementDocx({ client: pre.plant.client, site: pre.plant.site, issuer: ISSUER, from: first, to: last, rows, logo: await getLogo(), test: synced });
  if (pdf.byteLength > MAX_FILE || docx.byteLength > MAX_FILE) throw new BillingError('The files came out too large.', 413);
  const token = randomBytes(5).toString('hex');
  const docxKey = statementKey(plantId, first, last, token, 'docx'), pdfKey = statementKey(plantId, first, last, token, 'pdf');
  const mwh = Math.round(pre.days.reduce((s, d) => s + d.mwh, 0) * 10_000) / 10_000;

  try {
    return await withUserWrite(user.id, async (q) => {
      await q(`SELECT pg_advisory_xact_lock(hashtext('iex_statement'), $1)`, [plantId]);
      await plantFor(q, plantId);
      const [row] = await q<{ id: number }>(
        `INSERT INTO iex_statement (plant_id, period_from, period_to, days, mwh, amount, docx_key, docx_sha256, docx_bytes, pdf_key, pdf_sha256, pdf_bytes, pdf_pages, sources, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb, app_user_id()) RETURNING id`,
        [plantId, first, last, pre.days.length, mwh, rupees(totals.total), docxKey, sha256(docx), docx.byteLength, pdfKey, sha256(pdf), pdf.byteLength, pdfPages,
          JSON.stringify(reports.map((r, i) => ({ annexure: i + 1, date: r.date, market: r.market, source: r.source })))]);
      for (const d of pre.days) {
        await q(`INSERT INTO iex_statement_day (statement_id, plant_id, market, delivery_date, mwh, amount) VALUES ($1, $2, $3, $4, $5, $6)`,
          [row!.id, plantId, d.market, d.date, d.mwh, rupees(d.amount)]);
      }
      await q(`SET CONSTRAINTS ALL IMMEDIATE`);
      // stored last: a failure here rolls the statement back
      await putBillingFile(docxKey, docx);
      await putBillingFile(pdfKey, pdf);
      return { id: Number(row!.id) };
    });
  } catch (e) {
    if (e instanceof BillingError) throw e;
    throw fromDb(e) ?? e;
  }
}

export async function cancelStatement(user: SessionUser, id: number, reason: string) {
  const why = reason.trim().slice(0, 500);
  if (why.length < 3) throw new BillingError('Say why it is cancelled.');
  try {
    return await withUserWrite(user.id, async (q) => {
      const r = await q(`UPDATE iex_statement SET cancelled_at = now(), cancel_reason = $2 WHERE id = $1 AND cancelled_at IS NULL RETURNING id`, [id, why]);
      if (!r.length) throw new BillingError('That statement is already cancelled, or you can’t change it.', 409);
      return { id };
    });
  } catch (e) {
    if (e instanceof BillingError) throw e;
    throw fromDb(e) ?? e;
  }
}

/** The plant first: 'Campa Muzaffarnagar - Statement - Bharatiyam Beverages Pvt. Ltd. - 2026-10-02 to 2026-10-28.docx' */
export const statementFileName = (kind: 'docx' | 'pdf', p: { client: string; site: string }, from: string, to: string) =>
  `${p.site.replace(/,/g, '')} - ${kind === 'docx' ? 'Statement' : 'Obligations'} - ${p.client} - ${from} to ${to}.${kind}`;

/** A statement's stored Word file or PDF, checked against its hash. */
export async function statementFile(user: SessionUser, id: number, kind: 'docx' | 'pdf'): Promise<{ name: string; type: string; data: Uint8Array }> {
  const s = await withUser(user.id, async (q) => (await q<{ plant_id: number; f: string; t: string; key: string; sha: string; cancelled: boolean }>(
    `SELECT plant_id, to_char(period_from, 'YYYY-MM-DD') AS f, to_char(period_to, 'YYYY-MM-DD') AS t, ${kind}_key AS key, ${kind}_sha256 AS sha,
            cancelled_at IS NOT NULL AS cancelled FROM iex_statement WHERE id = $1`, [id]))[0]);
  if (!s) throw new BillingError('That statement isn’t there.', 404);
  const p = BILLING_PLANTS.get(s.plant_id) ?? { client: 'Plant', site: String(s.plant_id) };
  let data: Uint8Array;
  try { data = await readBillingFile(s.key, MAX_FILE); } catch { throw new BillingError('The stored file can’t be read just now. Try again.', 502); }
  if (sha256(data) !== s.sha) throw new BillingError('The stored file doesn’t match what was made, so it isn’t served. Tell an admin.', 409);
  const name = statementFileName(kind, p, s.f, s.t).replace(/\.(docx|pdf)$/, s.cancelled ? ' - CANCELLED.$1' : '.$1');
  return { name, type: kind === 'docx' ? DOCX : 'application/pdf', data };
}

// ------------------------------------------------------------------------------------------------------------------ email

export interface EmailRequest {
  plant: number; statementId: number | null; to: string; cc: string; greeting: string; subject: string;
  asOn: string | null; advance: null | { from: string; to: string; amount: string; basis: string }; note: string;
}

export function readEmailRequest(b: Record<string, unknown>): EmailRequest {
  const str = (k: string, max: number) => (typeof b[k] === 'string' ? (b[k] as string).slice(0, max) : '');
  const a = b.advance as Record<string, unknown> | null | undefined;
  return {
    plant: Number(b.plant), statementId: b.statementId == null || b.statementId === '' ? null : Number(b.statementId),
    to: str('to', 2000), cc: str('cc', 2000), greeting: str('greeting', 120), subject: str('subject', 300),
    asOn: typeof b.asOn === 'string' && b.asOn ? b.asOn : null, note: str('note', 3000),
    advance: a && typeof a === 'object' ? { from: String(a.from ?? ''), to: String(a.to ?? ''), amount: String(a.amount ?? ''), basis: String(a.basis ?? '').slice(0, 500) } : null,
  };
}

interface StatementRef {
  id: number; from: string; to: string; kwh: number; total: Paise;
  docxKey: string; docxSha: string; docxBytes: number; pdfKey: string; pdfSha: string; pdfBytes: number;
}
interface Built {
  plant: PlantOption; to: string[]; cc: string[]; greeting: string; subject: string; html: string; input: EmailInput;
  statement: StatementRef | null; advance: null | { from: string; to: string; amount: Paise; basis: string };
}

/** The email as it will go: checked, with its body built here from the database. `strict` checks the addresses too. */
async function buildEmail(q: Query, r: EmailRequest, strict: boolean): Promise<Built> {
  const plant = await plantFor(q, r.plant);
  const to = readAddresses(r.to), cc = readAddresses(r.cc);
  if (strict) {
    if (!to || !to.length) throw new BillingError('Enter who it goes to: one or more email addresses.');
    if (!cc) throw new BillingError('One of the CC addresses isn’t an email address.');
    if (to.length > 10 || cc.length > 10) throw new BillingError('At most 10 addresses in To and 10 in CC.');
  }
  let statement: StatementRef | null = null;
  if (r.statementId != null) {
    if (!Number.isSafeInteger(r.statementId) || r.statementId <= 0) throw new BillingError('Pick the statement.');
    const [s] = await q<Record<string, string | number | boolean>>(
      `SELECT id, plant_id, to_char(period_from, 'YYYY-MM-DD') AS f, to_char(period_to, 'YYYY-MM-DD') AS t, mwh, amount, docx_key, docx_sha256, pdf_key, pdf_sha256,
              docx_bytes, pdf_bytes, cancelled_at IS NOT NULL AS cancelled FROM iex_statement WHERE id = $1`, [r.statementId]);
    if (!s || Number(s.plant_id) !== r.plant) throw new BillingError('That statement isn’t there.', 404);
    if (s.cancelled) throw new BillingError('That statement is cancelled.', 409);
    statement = {
      id: Number(s.id), from: String(s.f), to: String(s.t), kwh: Math.round(Number(s.mwh) * 1_000_000) / 1000, total: p2(String(s.amount)),
      docxKey: String(s.docx_key), docxSha: String(s.docx_sha256), docxBytes: Number(s.docx_bytes),
      pdfKey: String(s.pdf_key), pdfSha: String(s.pdf_sha256), pdfBytes: Number(s.pdf_bytes),
    };
  }
  const today = istToday();
  const asOn = r.asOn ?? statement?.to ?? (await latestSynced(q, r.plant)) ?? today;
  if (!isIso(asOn) || asOn > today) throw new BillingError('The “as on” date is today at the latest.');
  const w = await walletOf(q, r.plant, asOn);
  const position = w.start && w.balance != null
    ? { asOn, start: w.start, opening: w.opening, consumed: w.consumed, received: w.received, adjusted: w.adjusted, balance: w.balance } : null;

  let advance: Built['advance'] = null;
  if (r.advance) {
    const { from, to: until } = r.advance;
    if (!isIso(from) || !isIso(until) || until < from) throw new BillingError('Pick the dates of the trading the funding is for.');
    if (from < today) throw new BillingError('Funding is for days to come: start today or later.');
    if (daysIn(from, until) > 92) throw new BillingError('At most 92 days of funding in one email.');
    const amount = readRupees(r.advance.amount);
    if (amount == null || amount <= 0) throw new BillingError('Enter the funding amount in rupees.');
    if (amount > 100_000_000_00) throw new BillingError('That amount is too large.');
    const basis = r.advance.basis.trim();
    if (basis.length < 3) throw new BillingError('Say how the funding amount was worked out.');
    advance = { from, to: until, amount, basis };
  }
  if (!statement && !advance && !position) throw new BillingError('There is nothing to send yet: make a statement, record a payment or ask for funding.', 409);

  const logo = await getLogo();
  const input: EmailInput = {
    greeting: r.greeting.trim(), client: plant.client, site: plant.site, issuer: ISSUER,
    statement: statement ? { from: statement.from, to: statement.to, kwh: statement.kwh, total: statement.total } : null, position, advance, note: r.note,
    attachments: statement ? [statementFileName('docx', plant, statement.from, statement.to), statementFileName('pdf', plant, statement.from, statement.to)] : [],
    logo: Boolean(logo),
  };
  const subject = r.subject.trim() || emailSubject(input);
  return { plant, to: to ?? [], cc: cc ?? [], greeting: r.greeting.trim(), subject, html: emailHtml(input), input, statement, advance };
}

export async function previewEmail(user: SessionUser, r: EmailRequest) {
  const b = await withUser(user.id, (q) => buildEmail(q, r, false));
  const s = b.statement;
  return {
    subject: b.subject, html: b.html, to: b.to, cc: b.cc, from: mailFrom() || null, mode: mailMode(),
    attachments: s ? [{ name: statementFileName('docx', b.plant, s.from, s.to), bytes: s.docxBytes }, { name: statementFileName('pdf', b.plant, s.from, s.to), bytes: s.pdfBytes }] : [],
  };
}

const MAX_MAIL = 24 * 1024 * 1024;   // Gmail takes 25 MB in all, after encoding

/** Send the email: it is recorded first, and its result after. */
export async function sendEmail(user: SessionUser, r: EmailRequest): Promise<{ id: number; where: string }> {
  if (!mailMode()) throw new BillingError('Email isn’t set up on this server yet: add SMTP_USER, SMTP_PASS and MAIL_FROM to its settings.', 503);
  const b = await withUser(user.id, (q) => buildEmail(q, r, true));
  const attachments: { filename: string; content: Uint8Array; contentType: string; cid?: string }[] = [];
  if (b.statement) {
    const s = b.statement;
    for (const [kind, key, sha] of [['docx', s.docxKey, s.docxSha], ['pdf', s.pdfKey, s.pdfSha]] as const) {
      let data: Uint8Array;
      try { data = await readBillingFile(key, MAX_FILE); } catch { throw new BillingError('The statement’s files can’t be read just now. Nothing was sent; try again.', 502); }
      if (sha256(data) !== sha) throw new BillingError('A stored file doesn’t match what was made, so nothing was sent. Tell an admin.', 409);
      attachments.push({ filename: statementFileName(kind, b.plant, s.from, s.to), content: data, contentType: kind === 'docx' ? DOCX : 'application/pdf' });
    }
  }
  const logo = b.input.logo ? await getLogo() : null;
  if (logo) attachments.push({ filename: `logo.${logo.type}`, content: logo.data, contentType: logo.type === 'png' ? 'image/png' : 'image/jpeg', cid: 'logo' });
  if (attachments.reduce((n, a) => n + a.content.byteLength, 0) * 1.37 > MAX_MAIL) throw new BillingError('The attachments are too large for one email (25 MB). Make a shorter statement.', 413);

  let id: number;
  try {
    id = await withUserWrite(user.id, async (q) => {
      const [row] = await q<{ id: number }>(
        `INSERT INTO iex_billing_email (plant_id, statement_id, to_addrs, cc_addrs, greeting, subject, balance, as_on, advance_amount, advance_from, advance_to,
                                        body_html, attachments, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, app_user_id()) RETURNING id`,
        [r.plant, b.statement?.id ?? null, b.to, b.cc, b.greeting || 'Sir/Madam', b.subject, b.input.position ? rupees(b.input.position.balance) : null,
          b.input.position?.asOn ?? null, b.advance ? rupees(b.advance.amount) : null, b.advance?.from ?? null, b.advance?.to ?? null, b.html,
          JSON.stringify(attachments.map((a) => ({ name: a.filename, sha256: sha256(a.content), bytes: a.content.byteLength })))]);
      return Number(row!.id);
    });
  } catch (e) {
    if (e instanceof BillingError) throw e;
    throw fromDb(e) ?? e;
  }
  try {
    const sent = await sendMail({ to: b.to, cc: b.cc, subject: b.subject, html: b.html, attachments });
    await withUserWrite(user.id, (q) => q(`UPDATE iex_billing_email SET sent_at = now(), message_id = $2 WHERE id = $1`, [id, sent.messageId.slice(0, 300)]));
    return { id, where: sent.where };
  } catch (e) {
    const msg = ((e as Error).message || 'the mail server refused it').replace(/\.$/, '').slice(0, 300);
    await withUserWrite(user.id, (q) => q(`UPDATE iex_billing_email SET error = $2 WHERE id = $1`, [id, msg])).catch(() => {});
    throw new BillingError(`The email wasn’t sent: ${msg}.`, 502);
  }
}
