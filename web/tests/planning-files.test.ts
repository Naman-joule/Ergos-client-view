import { test } from 'node:test';
import assert from 'node:assert/strict';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { readMonthly, readProduction } from '../lib/planning/history-file.ts';
import { cleanInputs, cleanLimits, cleanMonth, cleanName, cleanReason, cleanSeason, canonical, num } from '../lib/planning/rules.ts';
import { dateOf, monthOf, NOT_CALCULATED, numberOf, readSheets, unitOf, type Cell } from '../lib/planning/sheet-file.ts';
import { readSkuPlan } from '../lib/planning/sku-file.ts';
import { historyTemplate, planWorkbook, skuTemplate } from '../lib/planning/xlsx.ts';
import { model, MONTH, plan, SKUS, usual } from './planning-fixture.ts';

const HEAD: Cell[] = ['SKU code', 'SKU name', 'Unit', 'Planned quantity'];
const sku = (rows: Cell[][], c: Partial<Parameters<typeof readSkuPlan>[1]> = {}, more: { name: string; rows: Cell[][] }[] = []) =>
  readSkuPlan([{ name: 'SKU plan', rows: [HEAD, ...rows] }, ...more], { skus: SKUS, usual, plant: 'T1', month: MONTH, start: null, ...c });
const full: Cell[][] = [['AB100', '', 'CAR', 30_000], ['AB200', '', 'CAR', 12_000], ['AB300', '', 'PAC', 100]];

test('SKU plan: quantities, other units, and totals left out', () => {
  assert.deepEqual(sku([...full, ['Total', '', '', 42_100]]).qty, { AB100: 30_000, AB200: 12_000, AB300: 100 });
  assert.equal(sku([['ab 100', '', 'T', 300], ...full.slice(1)]).qty.AB100, 30_000);
  assert.equal(sku([['AB100', '', 'kg', '3,00,000'], ...full.slice(1)]).qty.AB100, 30_000);
  assert.match(sku([['AB300', '', 'kg', 5], ...full.slice(0, 2)]).errors[0]!, /no weight on record/);
  assert.match(sku([['AB100', '', 'NOS', 5], ...full.slice(1)]).errors[0]!, /counted in cartons/);
});

test('SKU plan: a formula with no result is an error, never a blank', () => {
  const r = sku([['AB100', '', 'CAR', NOT_CALCULATED], ...full.slice(1)]);
  assert.match(r.errors[0]!, /^Row 2: the quantity is a formula with no result/);
});

test('SKU plan: what is wrong is listed, not guessed', () => {
  for (const [q, name] of [['lots', 'text'], [-5, 'negative'], [1e12, 'absurd']] as const) assert.equal(sku([['AB100', '', 'CAR', q], ...full.slice(1)]).errorCount, 1, name);
  assert.match(sku([['', 'Plain Sev', 'CAR', 5], ...full]).errors[0]!, /no SKU code/);
  assert.match(sku([['ZZ999', '', 'CAR', 5], ...full]).warnings.join(), /not in the production history/);
  assert.match(sku(full.slice(1)).warnings.join(), /1 SKUs usually made \(300 t\) are not in the file/);
  assert.match(sku([['AB100', '', 'CAR', null], ...full.slice(1)]).warnings.join(), /left blank/);
  assert.match(sku([...full, ['AB100', '', 'CAR', 1]]).warnings.join(), /more than once/);
  assert.match(sku([['AB100', '', 'CAR', 0]]).errors[0]!, /No planned quantity/);
  assert.throws(() => readSkuPlan([{ name: 'x', rows: [['a', 'b']] }], { skus: SKUS, usual, plant: 'T1', month: MONTH, start: null }), /No table found/);
});

test('SKU plan: a file for another plant, month or part of the month is refused', () => {
  const at = (line: string, start: string | null = null) => readSkuPlan([{ name: 'SKU plan', rows: [[line], HEAD, ...full] }], { skus: SKUS, usual, plant: 'T1', month: MONTH, start }).errors;
  assert.deepEqual(at('Plan for: T1, 2030-01'), []);
  assert.match(at('Plan for: T2, 2030-01')[0]!, /for T2/);
  assert.match(at('Plan for: T1, 2030-02')[0]!, /2030-02/);
  assert.match(at('Plan for: T1, 2030-01', '2030-01-16')[0]!, /whole month/);
  assert.deepEqual(at('Plan for: T1, 2030-01, from 2030-01-16', '2030-01-16'), []);
});

test('SKU plan: days off', () => {
  const off = (rows: Cell[][], start: string | null = null) => sku(full, { start }, [{ name: 'Days off', rows: [['Date', 'Reason'], ...rows] }]);
  assert.deepEqual(off([['14-01-2030'], [new Date('2030-01-26T00:00:00Z')]]).offDays, ['2030-01-14', '2030-01-26']);
  assert.match(off([['14-02-2030']]).errors[0]!, /not in 2030-01/);
  assert.match(off([['31-02-2030']]).errors[0]!, /not a date/);
  assert.match(off([['03-01-2030']], '2030-01-16').warnings.join(), /ignored/);
  assert.match(off(Array.from({ length: 31 }, (_, i) => [`${i + 1}-01-2030`])).errors[0]!, /Every day/);
});

const months = (v: (i: number) => Cell): Cell[][] => [['Month', 'MWh'], ...Array.from({ length: 12 }, (_, i): Cell[] => [`2029-${String(i + 1).padStart(2, '0')}`, v(i)])];
test('monthly history: read, or refused in words', () => {
  const read = (rows: Cell[][]) => readMonthly([{ name: 'S', rows }]);
  assert.equal(read(months((i) => 900 + i)).length, 12);
  assert.throws(() => read(months(() => 0)), /zero/);
  assert.throws(() => read(months((i) => (i ? 5 : -5))), /negative/);
  assert.throws(() => read(months((i) => (i ? 5 : NOT_CALCULATED))), /formulas with no result/);
  assert.throws(() => read(months(() => 1e12)), /too large/);
  assert.throws(() => read(months(() => 1).slice(0, 3)), /need 3 to 120/);
  assert.throws(() => read([['a', 'b'], ['c', 'd']]), /No column of months/);
  assert.throws(() => read([]), /empty/);
});

test('production history: rows, weights and shutdowns', () => {
  const read = (rows: Cell[][]) => readProduction([{ name: 'Production', rows: [['Date (DD-MM-YYYY)', 'SKU code', 'Quantity made', 'Unit'], ...rows] },
    { name: 'SKU weights', rows: [['SKU code', 'SKU name', 'Unit', 'Net weight of one unit (kg)'], ['AB100', 'Plain Sev', 'CAR', 10]] }, { name: 'Shutdown days', rows: [['Date', 'Reason'], ['26-01-2029', 'Holiday']] }],
    { today: '2029-12-21', known: new Map() });
  const ok = read([['01-10-2029', 'AB100', 100, 'CAR'], ['01-10-2029', 'AB100', 50, 'CAR'], ['02-10-2029', 'AB100', 100, null]]);
  assert.deepEqual([ok.errorCount, ok.rows.length, ok.rows[0]!.qty, ok.tonnes, ok.from, ok.to], [0, 2, 150, 2.5, '2029-10-01', '2029-10-02']);
  assert.deepEqual(ok.shutdowns, [{ date: '2029-01-26', reason: 'Holiday' }]);
  for (const [row, want] of [[['22-12-2029', 'AB100', 1, 'CAR'], /future/], [['31-02-2029', 'AB100', 1, 'CAR'], /not a date/], [['01-10-2029', 'AB100', -1, 'CAR'], /not a quantity/], [['01-10-2029', 'AB100', NOT_CALCULATED, 'CAR'], /formula/],
    [['01-10-2029', '', 1, 'CAR'], /no SKU code/], [['01-10-2029', '<b>x</b>', 1, 'CAR'], /not a SKU code/], [['01-10-2029', 'AB100', 1, 'PAC'], /in PAC here and in CAR/], [['01-10-2019', 'AB100', 1, 'CAR'], /too long ago/]] as [Cell[], RegExp][]) assert.match(read([row]).errors[0]!, want);
});

test('dates the Indian way; impossible ones are refused', () => {
  assert.equal(dateOf('03-04-2029'), '2029-04-03');
  assert.equal(dateOf('3 Apr 2029'), '2029-04-03');
  for (const bad of ['31-02-2029', '2029-13-01', '45', 'soon', '29-02-2029']) assert.equal(dateOf(bad), null, bad);
  assert.equal(monthOf('Oct-29'), '2029-10');
  assert.equal(numberOf('1,250.5'), 1250.5);
  for (const bad of ['1.2.3', '12 kg', '', 'NaN', 'Infinity']) assert.equal(numberOf(bad), null, bad);
  assert.equal(unitOf('constructor'), null);
});

test('templates: read back as themselves, with a filled quantity', async () => {
  const file = await skuTemplate({ plant: 'T1', plantName: 'TEST PLANT 1', month: MONTH, start: '2030-01-16', skus: SKUS, usual });
  const zip = unzipSync(file), xml = strFromU8(zip['xl/worksheets/sheet1.xml']!);
  assert.ok(xml.includes('<dataValidation ') && !xml.includes('918273645'), 'the rule is there, the stand-in number is not');
  const c = { skus: SKUS, usual, plant: 'T1', month: MONTH, start: '2030-01-16' };
  assert.match(readSkuPlan(await readSheets(file, 'a.xlsx'), c).errors.join(), /No planned quantity/);
  // the first yellow cell filled, then filled by a formula Excel never worked out
  const put = (cell: string) => zipSync({ ...zip, 'xl/worksheets/sheet1.xml': strToU8(xml.replace(/<c r="E6"([^>]*?)\s*(\/>|>.*?<\/c>)/, (_, a: string) => `<c r="E6"${a.replace(/ t="\w+"/, '')}>${cell}</c>`)) });
  assert.equal(readSkuPlan(await readSheets(put('<v>1234</v>'), 'a.xlsx'), c).qty.AB100, 1234);
  assert.match(readSkuPlan(await readSheets(put('<f>1+1</f>'), 'a.xlsx'), c).errors[0]!, /^Row 6: .*formula/);
  assert.equal(readSkuPlan(await readSheets(put('<f>1+1</f><v>2</v>'), 'a.xlsx'), c).qty.AB100, 2);
  const history = await readSheets(await historyTemplate({ plant: 'T1', periods: [{ from: '2029-04-01', to: '2029-10-25' }], until: null }), 'h.xlsx');
  assert.throws(() => readProduction(history, { today: '2029-12-21', known: new Map() }), /has no rows/);
});

test('the bid workbook holds every block', async () => {
  const r = plan(), sheets = await readSheets(await planWorkbook(r, { hash: 'abc', at: '2029-12-21T10:00:00Z', by: 'Test' }), 'p.xlsx');
  assert.equal(sheets.length, 32);      // a summary, then a sheet for each day
  assert.deepEqual(sheets.slice(1).flatMap((s) => s.rows.slice(3, 99).map((x) => [x[0], x[5], x[6]])), r.blocks.map((b) => [b.block, b.mw, b.mw > 0 ? b.maxPrice : 0]));
});

test('files that are not what they say are refused', async () => {
  const no = (d: Uint8Array, name: string, want: RegExp) => assert.rejects(readSheets(d, name), want);
  await no(new Uint8Array(), 'a.xlsx', /empty/);
  await no(strToU8('<html>'), 'a.xlsx', /does not open as Excel/);
  await no(strToU8('x'), 'a.pdf', /Upload an Excel/);
  await no(zipSync({ 'a.txt': strToU8('x') }), 'a.xlsx', /does not open as Excel/);
  await no(new Uint8Array(4 * 1024 * 1024 + 1), 'a.csv', /over 4 MB/);
  await no(zipSync({ 'xl/worksheets/sheet1.xml': new Uint8Array(81 * 1024 * 1024) }), 'a.xlsx', /too large once opened/);
  assert.deepEqual((await readSheets(strToU8('\uFEFFa;b\r\n"1;2";3'), 'a.csv'))[0]!.rows, [['a', 'b'], ['1;2', '3']]);
});

const clean = (b: unknown, m: typeof model | null = model) => cleanInputs(b, { month: MONTH, choice: 'normal', model: m, rev: null });
test('inputs: only what a plan can hold gets in', () => {
  for (const junk of [null, 5, 'x', [], { mode: 'evil', off_days: 'all', mw_segments: 7, settings: [] }]) assert.deepEqual(clean(junk), { mode: 'season', off_days: [], mw_segments: [], pct_prev: null, qty: {}, settings: {} });
  assert.deepEqual(clean({ off_days: ['2030-01-09', '2030-01-09', '2030-02-01', '2030-01-32', 4] }).off_days, ['2030-01-09']);
  assert.throws(() => clean({ mw_segments: [{ mw: 1, from: '2030-01-20', to: '2030-01-10' }] }), /after its last day/);
  assert.equal(clean({ mw_segments: Array.from({ length: 30 }, () => ({ mw: 1 })) }).mw_segments.length, 12);
  assert.deepEqual(clean({ settings: { quantity_buffer: 5, price_margin: -3, fppa_pct: 400 } }).settings, { quantity_buffer: 0.9, price_margin: 0 });
  assert.deepEqual(clean({ mode: 'production', qty: { AB100: 5, EVIL: 9, AB200: -1, __proto__: 3 } }).qty, { AB100: 5 });
  assert.deepEqual(clean({ mode: 'production' }).qty, usual);
  assert.equal(clean({ mode: 'production' }, null).mode, 'season');
});

test('limits, seasons, months and text', () => {
  assert.deepEqual(cleanLimits({ noc_mw: '', contract_kva: null, noc_valid_to: '' }), { noc_mw: null, contract_kva: null, noc_valid_to: null });
  assert.equal(cleanLimits({ noc_mw: 0 }).noc_mw, 0);
  for (const bad of [{ noc_mw: 'two' }, { noc_mw: -1 }, { contract_kva: 1e9 }, { noc_valid_to: '2030-02-30' }, { noc_valid_to: 'soon' }, null]) assert.throws(() => cleanLimits(bad));
  assert.deepEqual(cleanSeason({ '01': 'lean', '02': 'normal', '13': 'high', '03': 'huge' }), { '01': 'lean' });
  for (const bad of ['2030-13', '2020-01', '2040-01', '', null]) assert.throws(() => cleanMonth(bad));
  assert.equal(cleanReason('  a\u0000\nb '), 'a b');
  assert.equal(cleanName('../../etc/passwd', 'f'), 'passwd');
  assert.deepEqual([num('1,250', 0, 1e9), num(NaN, 0, 1), num(true, 0, 1), num('0.5', 0, 1)], [null, null, null, 0.5]);
  assert.equal(canonical({ b: 1, a: [undefined, { d: 1, c: 2 }] }), canonical({ a: [null, { c: 2, d: 1 }], b: 1 }));
});
