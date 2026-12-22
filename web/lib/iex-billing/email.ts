// The IEX billing email's body, in the layout Aayuda already sends: the logo, "Dear …", 1. Power Trading Summary (the
// statement's period, energy and cost), 2. Payments & Outstanding Summary (the wallet as on a date), 3. Payment & Funding
// (the outstanding amount, and any funding asked for days to come). Built on the server from the database, never from
// text the browser sends, except the greeting and an optional note, which are escaped. Pure, so node:test can load it.
import { inr, type Paise } from './money.ts';
import { periodText } from './calc.ts';

export interface EmailInput {
  greeting: string; client: string; site: string; issuer: string;
  statement: null | { from: string; to: string; kwh: number; total: Paise };
  /** the wallet as on asOn; balance − is owed by the plant */
  position: null | { asOn: string; start: string; opening: Paise; consumed: Paise; received: Paise; adjusted: Paise; balance: Paise };
  advance: null | { from: string; to: string; amount: Paise; basis: string };
  note: string;
  attachments: string[];
  /** an inline logo, sent as cid:logo */
  logo: boolean;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const kwh = (v: number) => v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const paren = (p: Paise) => `(${inr(p, { decimals: true })})`;
const money = (p: Paise) => inr(p, { decimals: true });

const OLIVE = '#4a4520', FILL = '#f1ead6', ROW = '#faf7ef', LINE = '#e3dcc6', RED = '#b5544a', INK = '#2b2b2b';
const H2 = `margin:28px 0 10px;font-size:19px;line-height:26px;font-weight:700;color:${OLIVE}`;
const P = `margin:0 0 12px;font-size:15px;line-height:24px;color:${INK}`;

function table(head: [string, string], rows: { label: string; value: string; strong?: boolean; red?: boolean }[]): string {
  const th = `padding:12px 16px;font-size:13px;font-weight:700;color:${OLIVE};background:${FILL};border-bottom:1px solid ${LINE}`;
  return `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;border:1px solid ${LINE};max-width:640px">
<tr><td style="${th}">${esc(head[0])}</td><td style="${th};text-align:right">${esc(head[1])}</td></tr>
${rows.map((r, i) => {
    const td = `padding:12px 16px;font-size:15px;color:${r.red ? RED : INK};${r.strong || r.red ? 'font-weight:700;' : ''}background:${r.red || i % 2 === 0 ? ROW : '#ffffff'};border-top:1px solid ${LINE}`;
    return `<tr><td style="${td}">${esc(r.label)}</td><td style="${td};text-align:right;white-space:nowrap">${esc(r.value)}</td></tr>`;
  }).join('\n')}
</table>`;
}

export function emailSubject(i: Pick<EmailInput, 'site' | 'statement' | 'advance'>): string {
  if (i.statement) return `IEX Power Trading Statement – ${i.site} – ${periodText(i.statement.from, i.statement.to, true)}`;
  if (i.advance) return `Funding for IEX Power Trading – ${i.site} – ${periodText(i.advance.from, i.advance.to, true)}`;
  return `IEX Power Trading: Payment Position – ${i.site}`;
}

/** The outstanding amount (what the plant owes), or 0 when it has money with us. */
export const outstandingOf = (balance: Paise) => (balance < 0 ? -balance : 0);

export function emailHtml(i: EmailInput): string {
  const parts: string[] = [];
  if (i.logo) parts.push(`<img src="cid:logo" width="110" alt="${esc(i.issuer)}" style="display:block;margin:0 0 22px;border:0">`);
  parts.push(`<p style="${P}">Dear ${esc(i.greeting.trim() || 'Sir/Madam')},</p>`);
  const intro = [
    i.statement ? `the power trading summary for <b>${esc(i.site)}</b>` : null,
    i.position ? `the updated payment position for <b>${esc(i.client)}</b>` : null,
  ].filter(Boolean).join(' and ') || `the funding request for <b>${esc(i.site)}</b>`;
  // no second full stop after a name that ends in one (Pvt. Ltd.)
  parts.push(`<p style="${P}">Please find below ${intro}${/\.<\/b>$/.test(intro) ? '' : '.'}</p>`);

  let n = 0;
  if (i.statement) {
    parts.push(`<h2 style="${H2}">${++n}. Power Trading Summary</h2>`);
    parts.push(`<p style="${P}"><b>Period: ${esc(periodText(i.statement.from, i.statement.to, true))}</b></p>`);
    parts.push(table(['Particulars', 'Details'], [
      { label: 'Total Power Purchased', value: `${kwh(i.statement.kwh)} kWh`, strong: true },
      { label: 'Total Trading Cost (excluding CSS)', value: money(i.statement.total), strong: true },
    ]));
  }
  if (i.position) {
    const p = i.position, rows: { label: string; value: string; strong?: boolean; red?: boolean }[] = [];
    if (p.opening) rows.push({ label: p.opening > 0 ? 'Opening Balance (with us)' : 'Opening Balance (due)', value: p.opening > 0 ? paren(p.opening) : money(-p.opening) });
    rows.push({ label: 'Total Trading Cost (excluding CSS)', value: money(p.consumed) });
    rows.push({ label: 'Less: Payments Received', value: paren(p.received) });
    if (p.adjusted) rows.push({ label: p.adjusted > 0 ? 'Less: Adjustments' : 'Add: Adjustments', value: p.adjusted > 0 ? paren(p.adjusted) : money(-p.adjusted) });
    rows.push(p.balance < 0 ? { label: 'Current Outstanding', value: money(-p.balance), red: true } : { label: 'Balance with Us (in advance)', value: money(p.balance), strong: true });
    parts.push(`<h2 style="${H2}">${++n}. Payments &amp; Outstanding Summary</h2>`);
    parts.push(`<p style="margin:0 0 6px;font-size:15px;line-height:24px;color:${INK}"><b>As on: ${esc(periodText(p.asOn, p.asOn, true))}</b></p>`);
    parts.push(`<p style="${P}">Account period: ${esc(periodText(p.start, p.asOn, true))}</p>`);
    parts.push(table(['Particulars', 'Amount'], rows));
  }

  parts.push(`<h2 style="${H2}">${++n}. Payment &amp; Funding</h2>`);
  const owed = i.position ? outstandingOf(i.position.balance) : 0;
  const ask: string[] = [];
  if (owed) ask.push(`payment of the outstanding amount of <b>${esc(money(owed))}</b>`);
  if (i.advance) ask.push(`funding of <b>${esc(money(i.advance.amount))}</b> for power trading from ${esc(periodText(i.advance.from, i.advance.to, true))}`);
  if (ask.length) parts.push(`<p style="${P}">Kindly arrange ${ask.join(' and ')}${i.advance ? '' : ', and timely funding for upcoming power trading'}.</p>`);
  else parts.push(`<p style="${P}">Kindly arrange timely funding for upcoming power trading.</p>`);
  if (i.advance) parts.push(`<p style="margin:0 0 12px;font-size:13px;line-height:20px;color:#6b6b6b">How the funding is worked out: ${esc(i.advance.basis)}.</p>`);
  if (i.note.trim()) parts.push(...i.note.trim().split(/\n{2,}/).map((x) => `<p style="${P}">${esc(x).replace(/\n/g, '<br>')}</p>`));
  if (i.attachments.length) parts.push(`<p style="${P}">Attached: ${i.attachments.map(esc).join('; ')}.</p>`);
  parts.push(`<p style="margin:24px 0 0;font-size:15px;line-height:24px;color:${INK}">Regards,<br><b>${esc(i.issuer)}</b></p>`);

  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head>
<body style="margin:0;padding:24px;background:#ffffff;font-family:Helvetica,Arial,sans-serif">
<div style="max-width:660px">
${parts.join('\n')}
</div></body></html>`;
}

/** Comma, semicolon or space separated addresses; null if any is not an address. */
export function readAddresses(s: string): string[] | null {
  const list = s.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
  const ok = /^[^@\s<>,;"]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
  if (list.some((x) => !ok.test(x) || x.length > 254)) return null;
  return [...new Set(list.map((x) => x.toLowerCase()))];
}
