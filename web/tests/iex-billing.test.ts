import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
// fflate comes with docx
import { strFromU8, unzipSync } from 'fflate';
import { addDays, advanceSuggestion, byDateMarket, daysIn, iexDayText, isTraded, monthDays, periodText, statementRows, statementTotals } from '../lib/iex-billing/calc.ts';
import { statementDocx } from '../lib/iex-billing/docx/statement.ts';
import { emailHtml, emailSubject, outstandingOf, readAddresses, type EmailInput } from '../lib/iex-billing/email.ts';
import { fromDb } from '../lib/iex-billing/errors.ts';
import { dayPdf } from '../lib/iex-billing/pdf/day.ts';
import { mergePdfs } from '../lib/iex-billing/pdf/kit.ts';

// Made-up figures only.
// One IEX day, shaped like the API's report: signs as IEX gives them (a minus is money paid).
const iexDay = (date: string, buy: number, rate: number, market = 'RTM') => {
  const energy = -Math.round(buy * rate * 100) / 100, fees = -Math.round(buy * 20 * 100) / 100;
  const charges = [{ value: -34 }, { value: -1500.5 }], gst = [{ value: -Math.round(-fees * 18) / 100 }];
  const total = Math.round((energy + charges.reduce((x, c) => x + c.value, 0) + fees + gst[0]!.value) * 100) / 100;
  return { date, market, buyMwh: buy, sellMwh: 0, fundsPayinPayout: energy, charges, fees, gst, total };
};

test('dates', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2028-03-01', -1), '2028-02-29');
  assert.equal(daysIn('2026-12-01', '2026-12-07'), 7);
  assert.equal(daysIn('2026-12-01', '2026-12-01'), 1);
  const cal = monthDays('2026-02', [{ date: '2026-02-03', market: 'RTM', mwh: 1, amount: 100, statementId: null }]);
  assert.equal(cal.length, 28);
  assert.equal(cal[2]!.markets.length, 1);
  assert.equal(monthDays('2028-02', []).length, 29);
});

test('traded days add up in paise, and the order is date then DAM, RTM, GDAM', () => {
  const days = [
    { date: '2026-11-02', market: 'GDAM', mwh: 0.5, amount: 50_00 },
    { date: '2026-11-02', market: 'RTM', mwh: 2.25, amount: 1_23_456_78 },
    { date: '2026-11-01', market: 'RTM', mwh: 1.1, amount: 10 },
    { date: '2026-11-02', market: 'DAM', mwh: 1, amount: 1 },
  ];
  assert.deepEqual(days.slice().sort(byDateMarket).map((d) => `${d.date.slice(8)} ${d.market}`), ['01 RTM', '02 DAM', '02 RTM', '02 GDAM']);
  assert.equal(isTraded(0, 0), false);
  assert.equal(isTraded(0, 0.1), true);
});

test('statement rows: kWh, energy, charges and fees, GST and total, to the paisa', () => {
  // made up: 12,000 kWh; ₹40,000.01 energy; ₹20,500.75 charges and fees; ₹45.00 GST; ₹60,545.76 in all
  const oct2 = { date: '2026-10-02', market: 'RTM', buyMwh: 12, sellMwh: 0, fundsPayinPayout: -40000.01,
    charges: [{ value: -34 }, { value: -10000.5 }, { value: -5000 }, { value: -5000.25 }, { value: -216 }], fees: -250,
    gst: [{ value: -45 }], total: -60545.76 };
  const [r] = statementRows([oct2]);
  assert.deepEqual(r, { annexure: 1, date: '2026-10-02', market: 'RTM', kwh: 12000, energy: 40_000_01, gst: 45_00, charges: 20_500_75, total: 60_545_76 });
  const rows = statementRows([iexDay('2026-10-03', 31.25, 4000), iexDay('2026-10-04', 0.875, 3999.99, 'DAM'), oct2]);
  assert.deepEqual(rows.map((x) => x.annexure), [1, 2, 3]);
  for (const x of rows) assert.equal(x.energy + x.charges + x.gst, x.total);
  const t = statementTotals(rows);
  assert.equal(t.total, rows.reduce((a, x) => a + x.total, 0));
  assert.equal(t.kwh, 31250 + 875 + 12000);
});

test('periods and IEX dates in words', () => {
  assert.equal(periodText('2026-10-02', '2026-10-28'), '2 Oct 2026 – 28 Oct 2026');
  assert.equal(periodText('2026-10-02', '2026-10-28', true), '2–28 October 2026');
  assert.equal(periodText('2026-10-30', '2026-11-02', true), '30 October – 2 November 2026');
  assert.equal(periodText('2026-12-30', '2027-01-02', true), '30 December 2026 – 2 January 2027');
  assert.equal(periodText('2026-10-02', '2026-10-28', false, true), '2 October 2026 – 28 October 2026');
  assert.equal(periodText('2026-10-02', '2026-10-02', true), '2 October 2026');
  assert.equal(iexDayText('2026-10-02'), '02-Oct-2026');
  assert.equal(iexDayText('02-Oct-2026'), '02-Oct-2026');
});

test('advance: the average of the last 30 traded dates × days, rounded up to the rupee', () => {
  assert.equal(advanceSuggestion([], 7), null);
  const hist = Array.from({ length: 40 }, (_, i) => ({ date: addDays('2026-10-01', i), amount: (i + 1) * 100_00 }));
  hist.push({ date: '2026-11-09', amount: 50_00 }); // a second market on the last date adds to it
  hist.push({ date: '2026-11-11', amount: 0 }); // not traded: left out
  const s = advanceSuggestion(hist, 7)!;
  // last 30 dates: days 11..40 → ₹1,100..₹4,000, +₹50 on the last
  assert.equal(s.dates, 30);
  assert.equal(s.from, '2026-10-11');
  assert.equal(s.to, '2026-11-09');
  const perDay = Math.round((Array.from({ length: 30 }, (_, i) => (i + 11) * 100_00).reduce((a, b) => a + b, 0) + 50_00) / 30);
  assert.equal(s.perDay, perDay);
  assert.equal(s.amount, Math.ceil((perDay * 7) / 100) * 100);
  assert.match(s.basis, /last 30 traded days/);
});

test('database refusals in words', () => {
  assert.equal(fromDb({ code: '23514', message: 'iex billing: an advance is for days to come' })?.message, 'An advance is for days to come.');
  assert.equal(fromDb({ code: '23505', message: 'dup', constraint: 'iex_statement_day_once' })?.status, 409);
  assert.match(fromDb({ code: '23514', message: 'x', constraint: 'iex_billing_email_addrs' })!.message, /email address/);
  assert.equal(fromDb({ code: '42501', message: 'permission denied for table iex_statement' })?.status, 403);
  assert.equal(fromDb({ code: 'XX000', message: 'boom' }), null);
});

const pages = async (b: Uint8Array) => (await PDFDocument.load(b)).getPageCount();

test('the annexures: 2 pages a day, labelled, merged in order', async () => {
  const day = await dayPdf({
    date: '01-Nov-2026', market: 'RTM', entityId: 'E1', entityName: 'Example', portfolioId: 'P1', portfolioName: 'Example',
    buyMwh: 1.5, sellMwh: 0, fundsPayinPayout: -1000, charges: [{ label: 'CTU Transmission Charges', value: 0 }], fees: -2, gst: [{ label: 'IGST', value: -0.36 }],
    total: -1002.36, remarks: ['A remark'],
    blocks: Array.from({ length: 96 }, (_, i) => ({ period: `B${i + 1}`, qtyMw: i % 7 ? 0 : 1, rate: 3000, amount: i % 7 ? 0 : -750 })),
  }, { Name: 'IEX Signatory', Designation: 'Manager' }, 'Test plant', 'IEX data', 3);
  assert.equal(await pages(day), 2);
  const all = await mergePdfs([1, 2, 3].map((n) => ({ name: `Annexure ${n}`, data: day })), 'x', 'y');
  assert.equal(await pages(all), 3 * 2);
});

const png1x1 = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));

test('the Word statement: the daily table, totals, annexures, the note and the logo', async () => {
  const rows = statementRows(Array.from({ length: 22 }, (_, i) => iexDay(addDays('2026-10-02', i), 30 + i, 4100, i === 5 ? 'DAM' : 'RTM')));
  const t = statementTotals(rows);
  const docx = await statementDocx({ client: 'Example Foods Ltd', site: 'Test Site', issuer: 'Example Traders LLP', from: '2026-10-02', to: '2026-10-23', rows,
    logo: { data: png1x1, type: 'png', width: 1, height: 1 } });
  const zip = unzipSync(docx);
  const xml = strFromU8(zip['word/document.xml']!);
  const text = xml.replace(/<[^>]+>/g, ' ');
  assert.match(text, /Statement of IEX Power Purchased/);
  assert.match(text, /Example Foods Ltd · Test Site/);
  assert.match(text, /Annexure 22/);
  assert.match(text, /05-Oct-2026/);
  assert.match(text, /07-Oct-2026 DAM/);
  assert.match(text, /Cross-Subsidy Surcharge/);
  const money = (p: number) => (p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  assert.ok(text.includes(`₹ ${money(t.total)}`), 'the total reimbursement tile');
  assert.ok(text.includes('22 Days'));
  assert.equal(Object.keys(zip).filter((k) => /^word\/media\/.*\.png$/.test(k)).length, 1, 'the logo is embedded');
  const noLogo = await statementDocx({ client: 'A', site: 'B', issuer: 'C', from: '2026-10-02', to: '2026-10-02', rows: rows.slice(0, 1), logo: null });
  assert.equal(Object.keys(unzipSync(noLogo)).filter((k) => k.startsWith('word/media/')).length, 0);
});

const mail = (o: Partial<EmailInput> = {}): EmailInput => ({
  greeting: 'Tester', client: 'Example Foods Ltd', site: 'Test Site', issuer: 'Example Traders LLP',
  statement: { from: '2026-10-01', to: '2026-10-28', kwh: 123456.5, total: 12_34_567_89 },
  position: { asOn: '2026-10-28', start: '2026-10-01', opening: 0, consumed: 12_34_567_89, received: 2_00_000_10, adjusted: 0, balance: 2_00_000_10 - 12_34_567_89 },
  advance: null, note: '', attachments: ['Statement.docx', 'Obligations.pdf'], logo: true, ...o,
});

test('the email body: summary, payments and outstanding, funding; escaped', () => {
  const h = emailHtml(mail());
  assert.match(h, /Dear Tester,/);
  assert.match(h, /position for <b>Example Foods Ltd<\/b>\.<\/p>/);
  assert.match(emailHtml(mail({ client: 'X Pvt. Ltd.' })), /<b>X Pvt\. Ltd\.<\/b><\/p>/);
  assert.match(h, /1\. Power Trading Summary/);
  assert.match(h, /Period: 1–28 October 2026/);
  assert.match(h, /1,23,456\.50 kWh/);
  assert.match(h, /₹12,34,567\.89/);
  assert.match(h, /\(₹2,00,000\.10\)/);
  assert.match(h, /Current Outstanding/);
  assert.match(h, /₹10,34,567\.79/);
  assert.match(h, /3\. Payment &amp; Funding/);
  assert.match(h, /cid:logo/);
  assert.equal(outstandingOf(-5), 5);
  assert.equal(outstandingOf(5), 0);
  // money in hand: no outstanding line; funding asked
  const h2 = emailHtml(mail({ statement: null, position: { asOn: '2026-10-28', start: '2026-10-01', opening: 1_00_000_00, consumed: 50_000_00, received: 0, adjusted: -1_000_00, balance: 49_000_00 },
    advance: { from: '2026-12-23', to: '2026-12-29', amount: 7_00_000_00, basis: 'Average <b>x</b>' }, greeting: '<script>x</script>', note: 'Line one\nline two', logo: false }));
  assert.doesNotMatch(h2, /Current Outstanding/);
  assert.match(h2, /Balance with Us/);
  assert.match(h2, /Add: Adjustments/);
  assert.match(h2, /funding of <b>₹7,00,000\.00<\/b>/);
  assert.match(h2, /&lt;script&gt;/);
  assert.doesNotMatch(h2, /<script>/);
  assert.match(h2, /Average &lt;b&gt;x&lt;\/b&gt;/);
  assert.match(h2, /Line one<br>line two/);
  assert.doesNotMatch(h2, /cid:logo/);
  assert.equal(emailSubject(mail()), 'IEX Power Trading Statement – Test Site – 1–28 October 2026');
  assert.match(emailSubject(mail({ statement: null, advance: { from: '2026-12-23', to: '2026-12-29', amount: 1, basis: 'x' } })), /^Funding for IEX Power Trading/);
});

test('addresses: separated by commas, semicolons or spaces; any bad one refuses all', () => {
  assert.deepEqual(readAddresses('a@b.co, C@D.in;e@f.org  a@b.co'), ['a@b.co', 'c@d.in', 'e@f.org']);
  assert.deepEqual(readAddresses(''), []);
  assert.equal(readAddresses('a@b'), null);
  assert.equal(readAddresses('Name <a@b.co>'), null);
  assert.equal(readAddresses('a@b.co, x'), null);
});
