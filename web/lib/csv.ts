// CSV for spreadsheets: RFC 4180 quoting, a BOM so Excel reads UTF-8, CRLF line ends, and text that a
// spreadsheet would run as a formula (=, +, -, @, tab, CR at the start) prefixed with ' so it stays text.

export type CsvCell = string | number | null | undefined;

export function csvCell(v: CsvCell): string {
  if (v == null) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(header: string[], rows: CsvCell[][]): string {
  return '﻿' + [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
