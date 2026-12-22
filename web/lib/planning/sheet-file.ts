// An uploaded Excel or CSV file as plain cells. Used by the SKU plan, monthly history and production history readers.
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import readXlsxFile from 'read-excel-file/node';
import { PlanError } from './rules.ts';

export const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_UNPACKED = 80 * 1024 * 1024;
const MAX_ROWS = 60_000, MAX_COLS = 60;

/** A formula Excel never calculated, or an error such as #N/A: not blank, and not a value either. */
export const NOT_CALCULATED = Object.freeze({ formula: true });
export type Cell = string | number | boolean | Date | typeof NOT_CALCULATED | null;
export interface SheetIn { name: string; rows: Cell[][] }

const clean = (v: unknown): Cell => {
  if (v == null || v === '') return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  if (typeof v === 'string') return v.trim() ? v : null;
  return typeof v === 'number' || typeof v === 'boolean' ? v : String(v);
};

/** The Excel reader drops formulas without a result and error cells as if they were blank, which would plan a SKU at zero.
 *  They are given this text instead, before it reads the file. */
const NO_RESULT = '\u27e6no result\u27e7';
const markBroken = (xml: string): string => xml.replace(/<((?:\w+:)?)c(\s(?:[^<>]*[^<>/])?)>([\s\S]*?)<\/\1c>/g, (cell, ns: string, attrs: string, inner: string) => {
  const type = /\st="(\w+)"/.exec(attrs)?.[1], formula = /<(?:\w+:)?f[\s>/]/.test(inner), value = /<(?:\w+:)?v(?:\s[^>]*)?>[^<]+</.test(inner), text = type === 'str' && /<(?:\w+:)?v[\s>/]/.test(inner);
  if (type !== 'e' && (!formula || value || text)) return cell;
  return `<${ns}c${attrs.replace(/\st="\w+"/, '')} t="inlineStr"><${ns}is><${ns}t>${NO_RESULT}</${ns}t></${ns}is></${ns}c>`;
});

export function parseCsv(text: string): Cell[][] {
  const head = text.slice(0, 2000).split('\n')[0] ?? '', sep = [',', ';', '\t'].sort((a, b) => head.split(b).length - head.split(a).length)[0]!;
  const rows: Cell[][] = [];
  let row: Cell[] = [], cell = '', quoted = false;
  const endCell = () => { row.push(clean(cell)); cell = ''; }, endRow = () => { endCell(); rows.push(row); row = []; };
  for (let i = 0; i < text.length && rows.length < MAX_ROWS; i++) {
    const ch = text[i]!;
    if (quoted) { if (ch !== '"') cell += ch; else if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
    else if (ch === '"' && cell === '') quoted = true;
    else if (ch === sep) endCell();
    else if (ch === '\n') endRow();
    else if (ch !== '\r') cell += ch;
  }
  if (cell || row.length) endRow();
  return rows;
}

export async function readSheets(data: Uint8Array, filename: string): Promise<SheetIn[]> {
  if (!data.byteLength) throw new PlanError('The file is empty.');
  if (data.byteLength > MAX_FILE_BYTES) throw new PlanError('The file is over 4 MB. Send only the tables asked for.', 413);
  const zip = data[0] === 0x50 && data[1] === 0x4b;
  if (/\.csv$/i.test(filename) && !zip) {
    let text: string;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(data); } catch { text = new TextDecoder('windows-1252').decode(data); }
    return [{ name: 'CSV', rows: parseCsv(text.replace(/^\uFEFF/, '')) }];
  }
  if (!/\.xls[xm]$/i.test(filename)) throw new PlanError('Upload an Excel (.xlsx) or CSV file.');
  if (!zip) throw new PlanError('This file does not open as Excel. Save it again as .xlsx.');
  const unreadable = () => new PlanError('This file does not open as Excel. Save it again as .xlsx.');
  let unpacked = 0;
  try { unzipSync(data, { filter: (f) => { unpacked += f.originalSize; return false; } }); } catch { throw unreadable(); }
  if (unpacked > MAX_UNPACKED) throw new PlanError('The file is too large once opened. Send only the tables asked for.', 413);
  try {
    const files = unzipSync(data);
    for (const k of Object.keys(files)) if (/^xl\/worksheets\/[^/]+\.xml$/.test(k)) files[k] = strToU8(markBroken(strFromU8(files[k]!)));
    const sheets = await readXlsxFile(Buffer.from(zipSync(files, { level: 0 })), { trim: false });
    return sheets.map((s) => ({ name: s.sheet, rows: s.data.slice(0, MAX_ROWS).map((r) => r.slice(0, MAX_COLS).map((v) => (v === NO_RESULT ? NOT_CALCULATED : clean(v)))) }));
  } catch { throw unreadable(); }
}

export const textOf = (v: Cell | undefined): string => (v == null || v === NOT_CALCULATED ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v)).trim();
/** Lower case, with spaces, dots and underscores as one space: 'SKU_Code' and 'sku code' are the same heading. */
export const norm = (v: Cell | undefined): string => textOf(v).replace(/[\s_.]+/g, ' ').trim().toLowerCase();

export function numberOf(v: Cell | undefined): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const s = v.replace(/,/g, '').trim();
  return /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s) ? Number(s) : null;
}

const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const monthNo = (s: string) => { const i = MON.indexOf(s.slice(0, 3).toLowerCase()); return i < 0 ? null : i + 1; };
const ymd = (y: number, m: number | null, d: number): string | null => {
  if (!m) return null;
  const t = new Date(Date.UTC(y < 100 ? 2000 + y : y, m - 1, d));
  return t.getUTCMonth() === m - 1 && t.getUTCDate() === d && t.getUTCFullYear() >= 2000 && t.getUTCFullYear() <= 2100 ? t.toISOString().slice(0, 10) : null;
};
/** A day, written the Indian way (day first) or as YYYY-MM-DD; null when it is not one. */
export function dateOf(v: Cell | undefined): string | null {
  if (v instanceof Date) { const s = new Date(Math.round(v.getTime() / 1000) * 1000).toISOString().slice(0, 10); return s >= '2000-01-01' && s <= '2100-12-31' ? s : null; }
  const s = textOf(v).replace(/[T ]\d{1,2}:\d{2}(:\d{2}(\.\d+)?)?Z?$/, '');
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
  if (m) return ymd(+m[1]!, +m[2]!, +m[3]!);
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})$/.exec(s);
  if (m) return ymd(+m[3]!, +m[2]!, +m[1]!);
  m = /^(\d{1,2})[- ]([A-Za-z]{3,9})[- ,]+(\d{4}|\d{2})$/.exec(s);
  return m ? ymd(+m[3]!, monthNo(m[2]!), +m[1]!) : null;
}
/** 'YYYY-MM' from a month or any day in it. */
export function monthOf(v: Cell | undefined): string | null {
  const d = dateOf(v);
  if (d) return d.slice(0, 7);
  const s = textOf(v), p = (y: number, m: number | null) => ymd(y, m, 1)?.slice(0, 7) ?? null;
  let m = /^(\d{4})[-/. ]?(0[1-9]|1[0-2])$/.exec(s) ?? /^(\d{4})[-/.](\d{1,2})$/.exec(s);
  if (m) return p(+m[1]!, +m[2]!);
  m = /^(\d{1,2})[-/.](\d{4})$/.exec(s);
  if (m) return p(+m[2]!, +m[1]!);
  m = /^([A-Za-z]{3,9})[-/. ',]*(\d{4}|\d{2})$/.exec(s);
  return m ? p(+m[2]!, monthNo(m[1]!)) : null;
}

export const listed = (a: readonly string[], n = 8): string => a.slice(0, n).join(', ') + (a.length > n ? ` and ${a.length - n} more` : '');
export const UNITS: Record<string, string> = {
  CAR: 'CAR', CARTON: 'CAR', CARTONS: 'CAR', CTN: 'CAR', CASE: 'CAR', CASES: 'CAR', NOS: 'NOS', NO: 'NOS', PCS: 'NOS', PC: 'NOS', PIECE: 'NOS', PIECES: 'NOS', EA: 'NOS',
  PAC: 'PAC', PACK: 'PAC', PACKS: 'PAC', PKT: 'PAC', KG: 'KG', KGS: 'KG', T: 'T', MT: 'T', TON: 'T', TONS: 'T', TONNE: 'T', TONNES: 'T',
};
export const UNIT_NAME: Record<string, string> = { CAR: 'cartons', NOS: 'pieces', PAC: 'packs', KG: 'kg', T: 'tonnes' };
export const unitOf = (v: Cell | undefined): string | null => { const s = textOf(v).toUpperCase().replace(/\.+$/, ''); return Object.hasOwn(UNITS, s) ? UNITS[s]! : null; };
