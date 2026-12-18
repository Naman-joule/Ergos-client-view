import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Readable } from 'node:stream';
import { strFromU8, unzipSync } from 'fflate';
import writeXlsxFile from 'write-excel-file/node';
import { cellXml, colName, excelDate, rowStyles, styleKey, withLongSheet, type XRow } from '../lib/xlsx-stream.ts';

const toBuffer = async (s: Readable) => { const p: Buffer[] = []; for await (const c of s) p.push(Buffer.from(c)); return Buffer.concat(p); };
const build = (sheets: { sheet: string; data: XRow[] }[]) =>
  (writeXlsxFile(sheets as never, { fontFamily: 'Calibri', fontSize: 11 } as never).toStream as () => Promise<Readable>)();

/** every cell of sheet `n`: its value as text, and its style as the workbook defines it (so style numbers may differ) */
function cells(buf: Buffer, n = 1): Map<string, string> {
  const f = unzipSync(buf);
  const shared = [...strFromU8(f['xl/sharedStrings.xml'] ?? new Uint8Array()).matchAll(/<si>(.*?)<\/si>/gs)].map((m) => m[1]!.replace(/<[^>]+>/g, ''));
  const styles = strFromU8(f['xl/styles.xml']!);
  const xfs = [...(/<cellXfs[^>]*>(.*?)<\/cellXfs>/s.exec(styles)?.[1] ?? '').matchAll(/<xf\b.*?(?:\/>|<\/xf>)/gs)].map((m) => m[0]);
  const part = (tag: string, i: number) => [...(new RegExp(`<${tag}s[^>]*>(.*?)</${tag}s>`, 's').exec(styles)?.[1] ?? '').matchAll(new RegExp(`<${tag}\\b.*?(?:/>|</${tag}>)`, 'gs'))][i]?.[0] ?? '';
  const resolve = (s: number) => {
    const xf = xfs[s] ?? '';
    const id = (k: string) => Number(new RegExp(`${k}="(\\d+)"`).exec(xf)?.[1] ?? 0);
    const fmt = new RegExp(`<numFmt numFmtId="${id('numFmtId')}" formatCode="([^"]*)"`).exec(styles)?.[1] ?? String(id('numFmtId'));
    return [fmt, part('font', id('fontId')), part('fill', id('fillId')), part('border', id('borderId')), xf.replace(/^<xf\b[^>]*>|<\/xf>$/g, '')].join('|');
  };
  const out = new Map<string, string>();
  for (const c of strFromU8(f[`xl/worksheets/sheet${n}.xml`]!).matchAll(/<c\b([^>]*?)(?:\/>|>(.*?)<\/c>)/gs)) {
    const a = c[1]!, body = c[2] ?? '';
    const ref = /r="([A-Z]+\d+)"/.exec(a)![1]!;
    const v = /<v>(.*?)<\/v>/.exec(body)?.[1] ?? body.replace(/<[^>]+>/g, '');
    const value = /t="s"/.test(a) ? shared[Number(v)]! : v;
    out.set(ref, `${value} :: ${resolve(Number(/\bs="(\d+)"/.exec(a)?.[1] ?? 0))}`);
  }
  return out;
}

const line = { bottomBorderStyle: 'thin', bottomBorderColor: '#D5DDD8' };
const rows = (): XRow[] => Array.from({ length: 300 }, (_, i) => {
  const s = i % 96 === 0 ? { ...line, topBorderStyle: 'thin', topBorderColor: '#1F5C3F' } : line;
  return [
    { value: new Date(Date.UTC(2026, 0, 1, 0, 15 * i)), type: Date, format: 'dd-mm-yyyy hh:mm', align: 'left', ...s },
    { value: (i % 96) + 1, type: Number, format: '0', align: 'center', ...s },
    { value: i % 3 ? 'Normal' : 'Peak', type: String, ...(i % 3 ? s : { ...s, backgroundColor: '#FCE9D4' }) },
    i % 7 ? { value: i * 1.25, type: Number, format: '#,##0.00;[Red]-#,##0.00', align: 'right', ...s }
      : { value: 'No data available with JW', type: String, textColor: '#9AA39E', fontStyle: 'italic', fontSize: 9, align: 'center', ...s },
    { value: undefined, ...s },
    { value: 'A & B <solar>', type: String, ...s },
  ];
});
const head = (): XRow[] => [[{ value: 'Title', type: String, fontWeight: 'bold', fontSize: 16 }], [null], [{ value: 'Date', type: String, backgroundColor: '#1F5C3F', textColor: '#FFFFFF' }]];

test('a long sheet streamed row by row is the sheet write-excel-file writes: same values, same styles', async () => {
  const other = { sheet: 'Other', data: [[{ value: 'kept as it was', type: String }]] as XRow[] };
  const direct = cells(await toBuffer(await build([{ sheet: 'Long', data: [...head(), ...rows()] }, other])));
  const buf = await toBuffer(await withLongSheet([{ sheet: 'Long', data: head() }, other], 0, rows, build));
  const streamed = cells(buf);
  // write-excel-file leaves a value-less cell out; the stream keeps it, styled, with nothing in it
  const filled = (m: Map<string, string>) => new Map([...m].filter(([, v]) => !v.startsWith(' ::')));
  assert.deepEqual(filled(streamed), filled(direct));
  assert.equal(cells(buf, 2).get('A1'), cells(await toBuffer(await build([other])), 1).get('A1'), 'the other sheets are kept');
  assert.equal([...streamed.keys()].filter((k) => k.startsWith('A')).length, 302, 'title + header + 300 rows');
});

test('cells, columns and dates as Excel stores them', () => {
  assert.deepEqual([0, 25, 26, 51, 52, 701, 702].map(colName), ['A', 'Z', 'AA', 'AZ', 'BA', 'ZZ', 'AAA']);
  assert.equal(excelDate(new Date(Date.UTC(2026, 0, 1))), 46023, '1 Jan 2026');
  assert.equal(excelDate(new Date(Date.UTC(2026, 0, 1, 6))), 46023.25);
  assert.equal(cellXml('B2', 4, { value: 'x < y & z', type: String }), '<c r="B2" s="4" t="inlineStr"><is><t xml:space="preserve">x &lt; y &amp; z</t></is></c>');
  assert.equal(cellXml('C2', 5, { value: 12.5, type: Number }), '<c r="C2" s="5"><v>12.5</v></c>');
  assert.equal(cellXml('D2', 6, { value: undefined }), '<c r="D2" s="6"/>');
  assert.equal(cellXml('D2', undefined, null), '');
  assert.deepEqual([...rowStyles('<row r="7"><c r="A7" s="11"><v>1</v></c><c r="B7" t="s"><v>0</v></c><c r="AA7" s="3"/></row>')], [['A', 11], ['B', 0], ['AA', 3]]);
  assert.equal(styleKey({ value: 1, type: Number, format: '0' }), styleKey({ value: 2, type: Number, format: '0' }), 'the value doesn’t count');
  assert.notEqual(styleKey({ value: 1, type: Number }), styleKey({ value: 1, type: String }));
});
