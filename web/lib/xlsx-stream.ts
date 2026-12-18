// A workbook with one very long sheet, written without holding that sheet in memory. write-excel-file builds every
// cell of a workbook as objects and then as one XML string before zipping it: about 0.5 GB for each 1,00,000 rows, so
// a year of 15-minute data for a few plants runs a server out of memory. Here the long sheet's rows are only
// generated, twice and one at a time:
//   1. once to collect the distinct cell styles (a few dozen), which go into the long sheet as one sample row, so
//      write-excel-file builds the workbook (headers, other sheets, styles) and numbers each style as usual;
//   2. once more while that workbook is copied into a new zip, the sample row swapped for the real rows, written
//      straight into the compressed sheet in batches, each cell taking its style number from the sample.
// Pure apart from the zip, so the node:test suite can load it.

import { PassThrough, type Readable } from 'node:stream';
import { Zip, ZipDeflate, strToU8, strFromU8, unzipSync } from 'fflate';

/** A cell as write-excel-file takes it: a value, its type (Number, String, Date) and style properties. */
export type XCell = ({ value?: unknown; type?: unknown } & Record<string, unknown>) | null;
export type XRow = XCell[];

/** The most rows an Excel sheet holds. */
export const EXCEL_MAX_ROWS = 1_048_576;

/** What makes two cells look alike: everything but the value (a value's type decides its number format's use). */
export function styleKey(cell: XCell): string {
  if (!cell) return '';
  const o: Record<string, unknown> = {};
  for (const k of Object.keys(cell).sort()) {
    if (k === 'value') continue;
    const v = cell[k];
    o[k] = typeof v === 'function' ? (v as { name: string }).name : v;
  }
  return JSON.stringify(o);
}

/** Column letters: 0 → A, 25 → Z, 26 → AA. */
export function colName(i: number): string {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
  // characters XML 1.0 can't carry
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
/** Excel's date number: days since 30 Dec 1899, the time of day as a fraction (UTC, as write-excel-file writes it). */
export const excelDate = (d: Date) => d.getTime() / 86_400_000 + 25_569;

/** One cell's XML. `s` is its style number in the workbook's styles. */
export function cellXml(ref: string, s: number | undefined, cell: XCell): string {
  const st = s != null ? ` s="${s}"` : '';
  const v = cell?.value;
  if (v == null || v === '') return st ? `<c r="${ref}"${st}/>` : '';
  if (cell!.type === Number || typeof v === 'number') return Number.isFinite(v as number) ? `<c r="${ref}"${st}><v>${v}</v></c>` : `<c r="${ref}"${st}/>`;
  if (cell!.type === Date || v instanceof Date) return `<c r="${ref}"${st}><v>${excelDate(v as Date)}</v></c>`;
  if (cell!.type === Boolean || typeof v === 'boolean') return `<c r="${ref}"${st} t="b"><v>${v ? 1 : 0}</v></c>`;
  return `<c r="${ref}"${st} t="inlineStr"><is><t xml:space="preserve">${esc(String(v))}</t></is></c>`;
}

export function rowXml(r: number, row: XRow, style: (cell: XCell) => number | undefined): string {
  let out = `<row r="${r}">`;
  for (let i = 0; i < row.length; i++) out += cellXml(`${colName(i)}${r}`, style(row[i]!), row[i]!);
  return `${out}</row>`;
}

/** The style number of each cell in a sheet's row (its cells as write-excel-file wrote them), by column. */
export function rowStyles(rowXmlText: string): Map<string, number> {
  const m = new Map<string, number>();
  for (const c of rowXmlText.matchAll(/<c\b[^>]*\br="([A-Z]+)\d+"[^>]*>/g)) {
    const s = /\bs="(\d+)"/.exec(c[0]);
    m.set(c[1]!, s ? Number(s[1]) : 0);
  }
  return m;
}

const toBuffer = async (s: Readable) => { const parts: Buffer[] = []; for await (const c of s) parts.push(Buffer.from(c)); return Buffer.concat(parts); };
const tick = () => new Promise<void>((r) => setImmediate(r));

/**
 * The workbook write-excel-file makes of `sheets`, with `rows()` appended to sheet number `index` (0-based) after the
 * rows it already has. `rows` is called twice; it should generate its rows as it goes, not build them all first.
 * `build` is write-excel-file, given the sheets with the sample row added.
 */
export async function withLongSheet<S extends { data: XRow[] }>(sheets: S[], index: number, rows: () => Iterable<XRow>,
  build: (sheets: S[]) => Promise<Readable>): Promise<Readable> {
  // 1. the distinct styles, each with a cell that has it
  const samples = new Map<string, XCell>();
  let count = 0, width = 0;
  for (const row of rows()) {
    count++;
    width = Math.max(width, row.length);
    for (const cell of row) { const k = styleKey(cell); if (cell && !samples.has(k)) samples.set(k, cell); }
  }
  const sheet = sheets[index]!;
  const at = sheet.data.length + 1;              // the sample row's number, and the first real row's
  if (at + count - 1 > EXCEL_MAX_ROWS) throw new Error(`${at + count - 1} rows is more than an Excel sheet holds`);
  const keys = [...samples.keys()];
  const sampled = sheets.map((s, i) => (i === index ? { ...s, data: [...s.data, [...samples.values()]] } : s));
  const files = unzipSync(await toBuffer(await build(sampled)));

  // 2. the sheet's XML around the sample row, and the style number write-excel-file gave each sample
  const path = `xl/worksheets/sheet${index + 1}.xml`;
  const xml = files[path] ? strFromU8(files[path]!) : '';
  const i = xml.indexOf(`<row r="${at}"`);
  const j = i < 0 ? -1 : xml.indexOf('</row>', i);
  if (i < 0 || j < 0) throw new Error(`no sample row ${at} in ${path}`);
  const byCol = rowStyles(xml.slice(i, j + 6));
  const styleOf = new Map(keys.map((k, n) => [k, byCol.get(colName(n))]));
  const style = (cell: XCell) => (cell ? styleOf.get(styleKey(cell)) : undefined);
  const last = at + count - 1;
  const lastCol = colName(Math.max(width, 1) - 1);
  const head = xml.slice(0, i).replace(/<dimension ref="[^"]*"\s*\/>/, `<dimension ref="A1:${lastCol}${Math.max(last, at - 1)}"/>`);
  const tail = xml.slice(j + 6);

  // 3. the same files, the long sheet's rows written as they're generated
  const out = new PassThrough();
  const zip = new Zip((err, chunk, final) => {
    if (err) { out.destroy(err); return; }
    out.write(Buffer.from(chunk));
    if (final) out.end();
  });
  void (async () => {
    for (const [name, data] of Object.entries(files)) {
      const f = new ZipDeflate(name, { level: 6 });
      zip.add(f);
      if (name !== path) { f.push(data, true); continue; }
      f.push(strToU8(head));
      let r = at, batch = '';
      for (const row of rows()) {
        batch += rowXml(r++, row, style);
        if (batch.length > 1 << 20) { f.push(strToU8(batch)); batch = ''; await tick(); }
      }
      f.push(strToU8(batch + tail), true);
    }
    zip.end();
  })().catch((e) => out.destroy(e as Error));
  return out;
}
