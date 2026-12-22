// One day's IEX obligation report in one market, printed from the data IEX's API returns, for when IEX gives no PDF of
// its own. Two pages, as IEX lays its report out: the summary (funds, charges, fees, GST, total, remarks), then the 96
// trade blocks in two columns. Signs as IEX gives them: a minus is money paid. Each page says it was printed from IEX's
// data, so it is never taken for IEX's own document. Works in Node (tests) and on the server.
import type { ReportDay, Signatory } from '../dor.ts';
import { C, Doc } from './kit.ts';

const fmt = (v: number, dp = 2) => {
  const s = Math.abs(v).toLocaleString('en-IN', { minimumFractionDigits: dp, maximumFractionDigits: dp });
  return v < 0 ? `-${s}` : s;
};
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** IEX gives 01-Dec-2026; an ISO date is shown the same way */
const shown = (d: string) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d.slice(8)}-${MONTHS[Number(d.slice(5, 7)) - 1]}-${d.slice(0, 4)}` : d);

export async function dayPdf(day: ReportDay, signatory: Signatory | null, plantName: string, source: 'IEX data' | 'synced copy' = 'IEX data', annexure?: number): Promise<Uint8Array> {
  const doc = await Doc.create(`IEX obligation ${day.market} ${shown(day.date)}`, 'IEX data, printed by ergOS');
  const L = doc.left, W = doc.w, R = doc.right;
  const head = (page: number) => {
    doc.text('DAILY OBLIGATION SUMMARY REPORT', L, doc.y - 12, { size: 12, weight: 700, color: C.ink });
    doc.text(`${annexure ? `ANNEXURE ${annexure}  ·  ` : ''}REPORT - I  ·  ${day.market}`, L, doc.y - 12, { size: 9, weight: 600, color: C.muted, align: 'right', width: W });
    const from = source === 'IEX data' ? 'IEX’s Daily Obligation Report data (IEX API)' : 'ergOS’s synced copy of IEX’s report (TEST, not IEX’s document)';
    doc.text(`Printed from ${from} for ${plantName}. Page ${page} of 2.`, L, doc.y - 26, { size: 7, color: source === 'IEX data' ? C.muted : C.accentDark });
    doc.line(L, doc.y - 32, R, doc.y - 32, C.ink, 0.8);
    doc.y -= 44;
  };

  // ---- page 1: the summary
  head(1);
  const meta: [string, string][] = [
    ['Delivery Date', shown(day.date)], ['Market', day.market],
    ['Entity ID', day.entityId ?? '—'], ['Entity Name', day.entityName ?? '—'],
    ['Portfolio Code', day.portfolioId ?? '—'], ['Portfolio Name', day.portfolioName ?? '—'],
  ];
  const half = W / 2;
  meta.forEach(([k, v], i) => {
    const x = L + (i % 2) * half, y = doc.y - Math.floor(i / 2) * 16;
    doc.text(`${k} :`, x, y, { size: 8.5, weight: 600, color: C.ink });
    doc.text(v, x + 92, y, { size: doc.fit(v, half - 100, 8.5), color: C.body });
  });
  doc.y -= 3 * 16 + 10;

  const rowH = 17, valW = 150;
  const row = (label: string, value: number | null, o: { bold?: boolean; indent?: boolean; fill?: boolean } = {}) => {
    if (o.fill) doc.box(L, doc.y, W, rowH, { fill: C.head });
    doc.text(label, L + (o.indent ? 22 : 8), doc.y - 12, { size: 8.8, weight: o.bold ? 700 : 400, color: C.ink });
    if (value != null) doc.text(fmt(value), R - valW - 8, doc.y - 12, { size: 8.8, weight: o.bold ? 700 : 400, color: C.ink, align: 'right', width: valW });
    doc.line(L, doc.y - rowH, R, doc.y - rowH, C.rule, 0.5);
    doc.y -= rowH;
  };
  doc.line(L, doc.y, R, doc.y, C.rule, 0.5);
  row('Funds Payin(-) / Payout(+)', day.fundsPayinPayout, { bold: true });
  row('Charges', null, { bold: true, fill: true });
  for (const c of day.charges) row(c.label, c.value, { indent: true });
  row('Fees', day.fees, { bold: true });
  row('GST', null, { bold: true, fill: true });
  for (const g of day.gst) row(g.label, g.value, { indent: true });
  row('Total', day.total, { bold: true, fill: true });
  doc.y -= 14;
  if (day.remarks.length) {
    doc.text('Remarks :', L, doc.y, { size: 8.5, weight: 700, color: C.ink });
    doc.y -= 13;
    for (const r of day.remarks) doc.y -= doc.para(r, L, doc.y, W, { size: 8, color: C.body }) + 2;
  }

  // ---- page 2: the daily trade report
  doc.addPage();
  head(2);
  doc.text(`Daily Trade Report  ·  ${shown(day.date)}  ·  ${day.market}`, L, doc.y, { size: 9, weight: 700, color: C.ink });
  doc.y -= 10;
  const cw = [56, 52, 58, 85], gapX = W - 2 * cw.reduce((a, b) => a + b, 0);
  const heads = ['Period', 'Qty in MW', 'Rate/MWh', 'Amount in ₹'];
  const bh = 9.2;
  const drawRow = (vals: string[][], y: number, bold = false, fill = false) => {
    if (fill) doc.box(L, y, W, bh + 2, { fill: C.head });
    vals.forEach((side, s) => {
      let x = L + s * (cw.reduce((a, b) => a + b, 0) + gapX);
      side.forEach((v, j) => {
        doc.text(v, x + 3, y - 7.6, { size: 6.6, weight: bold ? 700 : 400, color: C.ink, align: j ? 'right' : 'left', width: cw[j]! - 6 });
        x += cw[j]!;
      });
    });
  };
  drawRow([heads, heads], doc.y, true, true);
  doc.y -= bh + 2;
  const left = day.blocks.slice(0, 48), right = day.blocks.slice(48);
  const cells = (b?: ReportDay['blocks'][number]) => (b ? [b.period, fmt(b.qtyMw), fmt(b.rate), fmt(b.amount)] : ['', '', '', '']);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    drawRow([cells(left[i]), cells(right[i])], doc.y);
    doc.y -= bh;
  }
  doc.line(L, doc.y - 1, R, doc.y - 1, C.ink, 0.6);
  doc.y -= 2;
  drawRow([['Total (Buy + Sell)', fmt(day.buyMwh + day.sellMwh, 4), '', fmt(day.fundsPayinPayout)], ['', '', '', '']], doc.y, true);
  doc.y -= bh + 16;
  if (signatory?.Name) {
    doc.text('Authorised Signatory (as given by IEX)', L, doc.y, { size: 8, weight: 700, color: C.ink });
    doc.text(`Name : ${signatory.Name}`, L, doc.y - 12, { size: 8, color: C.body });
    if (signatory.Designation) doc.text(`Designation : ${signatory.Designation}`, L, doc.y - 24, { size: 8, color: C.body });
  }
  return doc.bytes();
}
