// The Word statement sent with each IEX billing email: "Statement of IEX Power Purchased", in the layout Aayuda already
// sends (client, trading entity, period; three headline figures; the daily table, one row per IEX report, each pointing
// to its annexure in the PDF; the cross-subsidy note). Built with the docx package; works in Node (tests) and on the server.
import {
  AlignmentType, BorderStyle, Document, Footer, ImageRun, Packer, PageNumber, Paragraph, ShadingType, Table, TableCell, TableLayoutType,
  TableRow, TextRun, VerticalAlign, WidthType, type IBorderOptions, type ParagraphChild,
} from 'docx';
import { iexDayText, periodText, statementTotals, type StatementRow } from '../calc.ts';
import type { Paise } from '../money.ts';

const INK = '4A4A4A', MUTED = '8A8A8A', ACCENT = 'EA8B5A', SOFT = 'FFF1E7', SOFTER = 'FFF8F3', RULE = 'EFE3DA', EDGE = 'F5CDB4', FONT = 'Arial';
const PAGE_W = 11906, MARGIN = 835, BODY_W = PAGE_W - 2 * MARGIN;   // A4, in twentieths of a point

export interface StatementInput {
  client: string; site: string; issuer: string; from: string; to: string; rows: StatementRow[];
  logo: { data: Uint8Array; type: 'png' | 'jpg'; width: number; height: number } | null;
  /** printed from the synced copy on a local test copy: the statement says so */
  test?: boolean;
}

const money = (p: Paise) => {
  const s = (Math.abs(p) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return p < 0 ? `-${s}` : s;
};
const kwh = (v: number) => Math.round(v).toLocaleString('en-IN');

const none: IBorderOptions = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
const NO_BORDERS = { top: none, bottom: none, left: none, right: none, insideHorizontal: none, insideVertical: none };
const rule: IBorderOptions = { style: BorderStyle.SINGLE, size: 4, color: RULE };
const edge: IBorderOptions = { style: BorderStyle.SINGLE, size: 6, color: EDGE };
const EDGES = { top: edge, bottom: edge, left: edge, right: edge };

const run = (text: string, o: { size?: number; bold?: boolean; color?: string; italics?: boolean; caps?: boolean } = {}) =>
  new TextRun({ text, font: FONT, size: Math.round((o.size ?? 9) * 2), bold: o.bold, italics: o.italics, color: o.color ?? INK, allCaps: o.caps });
const para = (children: ParagraphChild[], o: { align?: (typeof AlignmentType)[keyof typeof AlignmentType]; before?: number; after?: number } = {}) =>
  new Paragraph({ children, alignment: o.align, spacing: { before: o.before ?? 0, after: o.after ?? 0 } });

function cell(children: Paragraph[], o: { width: number; fill?: string; borders?: Record<string, IBorderOptions>; pad?: number; span?: number } = { width: 0 }) {
  const pad = o.pad ?? 90;
  return new TableCell({
    children, width: { size: o.width, type: WidthType.DXA }, columnSpan: o.span, verticalAlign: VerticalAlign.CENTER,
    shading: o.fill ? { type: ShadingType.CLEAR, color: 'auto', fill: o.fill } : undefined,
    margins: { top: pad, bottom: pad, left: pad + 30, right: pad + 30 },
    borders: o.borders ?? { top: none, bottom: none, left: none, right: none },
  });
}

/** boxes side by side, bordered, with a gap between them */
function boxes(items: Paragraph[][], fill: string): Table {
  const gap = 160, w = Math.floor((BODY_W - gap * (items.length - 1)) / items.length);
  const cells: TableCell[] = [];
  items.forEach((c, i) => {
    if (i) cells.push(cell([para([])], { width: gap, pad: 0 }));
    cells.push(cell(c, { width: w, fill, pad: 130, borders: EDGES }));
  });
  return new Table({ rows: [new TableRow({ children: cells })], layout: TableLayoutType.FIXED, borders: NO_BORDERS,
    width: { size: BODY_W, type: WidthType.DXA }, columnWidths: cells.map((_, i) => (i % 2 ? gap : w)) });
}

export async function statementDocx(s: StatementInput): Promise<Uint8Array> {
  const t = statementTotals(s.rows);
  const period = periodText(s.from, s.to);
  const dates = new Set(s.rows.map((r) => r.date)).size;

  // the logo, top left, as Aayuda's statements have it
  const header = s.logo
    ? para([new ImageRun({ type: s.logo.type, data: s.logo.data, transformation: { width: 86, height: Math.round(86 * s.logo.height / s.logo.width) } })])
    : para([run(s.issuer, { size: 11, bold: true })]);

  const info = boxes([
    [para([run('Client name', { size: 7.5, bold: true, color: MUTED, caps: true })], { after: 40 }), para([run(`${s.client} · ${s.site}`, { size: 10, bold: true })])],
    [para([run('IEX trading entity', { size: 7.5, bold: true, color: MUTED, caps: true })], { after: 40 }), para([run(s.issuer, { size: 10, bold: true })])],
    [para([run('Statement period', { size: 7.5, bold: true, color: MUTED, caps: true })], { after: 40 }), para([run(period, { size: 10, bold: true })])],
  ], SOFTER);
  const tiles = boxes([
    [para([run(`${kwh(t.kwh)} kWh`, { size: 15, bold: true })], { after: 40, align: AlignmentType.CENTER }), para([run('Total energy delivered', { size: 7.5, bold: true, color: MUTED, caps: true })], { align: AlignmentType.CENTER })],
    [para([run(`₹ ${money(t.total)}`, { size: 15, bold: true })], { after: 40, align: AlignmentType.CENTER }), para([run('Total reimbursement', { size: 7.5, bold: true, color: MUTED, caps: true })], { align: AlignmentType.CENTER })],
    [para([run(`${dates} ${dates === 1 ? 'Day' : 'Days'}`, { size: 15, bold: true })], { after: 40, align: AlignmentType.CENTER }), para([run('Delivery days', { size: 7.5, bold: true, color: MUTED, caps: true })], { align: AlignmentType.CENTER })],
  ], SOFTER);

  // the daily table
  const cols = [600, 1500, 1150, 1450, 1450, 1000, 1500];
  cols.push(BODY_W - cols.reduce((a, b) => a + b, 0));
  const heads = ['S. No.', 'Delivery Date', 'Energy (kWh)', 'Energy Purchased Charge (₹)', 'Charges & Fees excl. GST (₹)', 'GST / Taxes (₹)', 'Total Reimbursement (₹)', 'Annexure'];
  const right = [false, false, true, true, true, true, true, false];
  const line = (texts: string[], o: { fill?: string; bold?: boolean; color?: string; size?: number } = {}) => new TableRow({
    cantSplit: true,
    children: texts.map((x, i) => cell([para([run(x, { size: o.size ?? 8, bold: o.bold, color: o.color })], { align: right[i] ? AlignmentType.RIGHT : i === 0 || i === 7 ? AlignmentType.CENTER : AlignmentType.LEFT })],
      { width: cols[i]!, fill: o.fill, pad: 70, borders: { top: none, left: none, right: none, bottom: rule } })),
  });
  const table = new Table({
    layout: TableLayoutType.FIXED, width: { size: BODY_W, type: WidthType.DXA }, columnWidths: cols, borders: NO_BORDERS,
    rows: [
      new TableRow({ tableHeader: true, cantSplit: true, children: heads.map((h, i) => cell([para([run(h, { size: 7.5, bold: true })], { align: right[i] ? AlignmentType.RIGHT : i === 0 || i === 7 ? AlignmentType.CENTER : AlignmentType.LEFT })],
        { width: cols[i]!, fill: SOFT, pad: 80, borders: { top: none, left: none, right: none, bottom: { style: BorderStyle.SINGLE, size: 12, color: ACCENT } } })) }),
      ...s.rows.map((r, i) => line([String(i + 1), `${iexDayText(r.date)}${r.market === 'RTM' ? '' : ` ${r.market}`}`, kwh(r.kwh), money(r.energy), money(r.charges), money(r.gst), money(r.total), `Annexure ${r.annexure}`])),
      line(['', 'Total', kwh(t.kwh), money(t.energy), money(t.charges), money(t.gst), money(t.total), ''], { fill: SOFT, bold: true }),
    ],
  });

  const footerText = `${s.client} · ${s.site}  •  ${s.issuer}  •  Statement Period: ${periodText(s.from, s.to, true)}`;
  const doc = new Document({
    creator: s.issuer, title: `Statement of IEX Power Purchased – ${s.client} · ${s.site} – ${period}`,
    styles: { default: { document: { run: { font: FONT, size: 18, color: INK } } } },
    sections: [{
      properties: { page: { size: { width: PAGE_W, height: 16838 }, margin: { top: 700, bottom: 700, left: MARGIN, right: MARGIN, header: 400, footer: 400 } } },
      footers: { default: new Footer({ children: [para([run(footerText, { size: 7, color: MUTED }), run('   ·   Page ', { size: 7, color: MUTED }),
        new TextRun({ children: [PageNumber.CURRENT], font: FONT, size: 14, color: MUTED })], { align: AlignmentType.CENTER })] }) },
      children: [
        header,
        para([run('Statement of IEX Power Purchased', { size: 20, bold: true })], { before: 300, after: 60, align: AlignmentType.CENTER }),
        para([run(periodText(s.from, s.to, false, true), { size: 11.5, color: MUTED })], { after: 320, align: AlignmentType.CENTER }),
        ...(s.test ? [para([run('TEST: printed from ergOS’s synced copy of IEX’s reports on a test server. Not for sending.', { size: 9, bold: true, color: 'B42318' })], { after: 160 })] : []),
        info,
        para([], { after: 160 }),
        tiles,
        para([run('Daily purchase details', { size: 9.5, bold: true, color: MUTED, caps: true })], { before: 320, after: 120 }),
        table,
        para([run('Note: ', { size: 8, bold: true, color: MUTED }), run('Cross-Subsidy Surcharge, as applicable, is excluded from the above reimbursement and shall be paid separately by the client to the concerned Distribution Licensee/DISCOM, in accordance with the applicable regulations and Standing Clearance. Each day’s amount is IEX’s Daily Obligation Report total for that day; the reports follow, in order, as the annexures in the accompanying PDF.', { size: 8, color: MUTED, italics: true })], { before: 200 }),
      ],
    }],
  });
  return new Uint8Array(await Packer.toBuffer(doc));
}
