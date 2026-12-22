// Excel files for planning: the SKU template for a plant manager, the production history template for a factory, and the month's
// bid workbook. write-excel-file has no dropdowns or column styles, so those are added to its finished file.
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import writeXlsxFile from 'write-excel-file/node';
import type { Cell, SheetData } from 'write-excel-file/node';
import { rowStyles } from '../xlsx-stream.ts';
import { blockTime, monthDays, monthName } from './calendar.ts';
import { BLOCK_KWH_PER_MW, type PlanResult } from './types.ts';

const FONT = { fontFamily: 'Arial', fontSize: 10 } as const;
const C = { head: '#DCE9E1', fill: '#FFF7DB', line: '#D9D9D9', warn: '#9A3412' };
type S = Record<string, unknown>;
const t = (value: string, s: S = {}) => ({ value, type: String, ...s }) as unknown as Cell;
const n = (value: number | null, format = '#,##0.##', s: S = {}) => (value == null || !Number.isFinite(value) ? null : ({ value, type: Number, format, ...s } as unknown as Cell));
const d = (ymd: string, s: S = {}) => ({ value: new Date(`${ymd}T00:00:00Z`), type: Date, format: 'dd-mm-yyyy', align: 'left', ...s }) as unknown as Cell;
const box = { borderStyle: 'thin', borderColor: C.line };
const head = (value: string) => t(value, { fontWeight: 'bold', backgroundColor: C.head, wrap: true, alignVertical: 'center', ...box });
/** An empty cell to fill in: yellow, with the format what is typed there should take. The writer takes no format on an empty
 *  cell, so it gets this number, which `build` takes out again. */
const EMPTY = 918273645;
const blank = (format?: string) => ({ ...(format ? { value: EMPTY, type: Number, format } : { value: undefined }), backgroundColor: C.fill, ...box }) as unknown as Cell;
const dmy = (ymd: string) => `${Number(ymd.slice(8))} ${monthName(ymd.slice(0, 7))}`;

interface Rule { area: string; type: 'list' | 'decimal' | 'date'; operator?: 'greaterThan' | 'greaterThanOrEqual' | 'between'; a: string; b?: string; title: string; error: string }
export interface SheetSpec {
  sheet: string; data: SheetData; columns: { width: number }[]; stickyRowsCount?: number; showGridLines?: boolean; orientation?: 'landscape';
  /** has cells to fill in: `blank`, `rules` or `columnStyleRow` */
  fillIn?: boolean;
  rules?: Rule[];
  /** the row whose cells' styles every empty row below takes, so a pasted or typed value keeps the column's format */
  columnStyleRow?: number;
}
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

async function build(specs: SheetSpec[]): Promise<Uint8Array> {
  const sheets = specs.map(({ rules: _r, columnStyleRow: _c, fillIn: _f, ...s }) => s);
  const files = unzipSync(new Uint8Array(await writeXlsxFile(sheets as never, FONT).toBuffer()));
  specs.forEach((s, i) => {
    if (!s.fillIn) return;
    const path = `xl/worksheets/sheet${i + 1}.xml`;
    let xml = strFromU8(files[path]!).replaceAll(`<v>${EMPTY}</v>`, '');
    if (s.columnStyleRow) {
      const at = xml.indexOf(`<row r="${s.columnStyleRow}"`), styles = rowStyles(xml.slice(at, xml.indexOf('</row>', at)));
      const cols = s.columns.map((c, k) => `<col min="${k + 1}" max="${k + 1}" width="${c.width}" customWidth="1" style="${styles.get(String.fromCharCode(65 + k)) ?? 0}"/>`).join('');
      xml = xml.replace(/<cols>.*?<\/cols>/s, `<cols>${cols}</cols>`);
    }
    if (s.rules?.length) {
      const body = s.rules.map((r) => `<dataValidation type="${r.type}"${r.operator && r.operator !== 'between' ? ` operator="${r.operator}"` : ''} allowBlank="1" showErrorMessage="1" errorTitle="${esc(r.title)}" error="${esc(r.error)}" sqref="${r.area}"><formula1>${esc(r.a)}</formula1>${r.b ? `<formula2>${esc(r.b)}</formula2>` : ''}</dataValidation>`).join('');
      const all = `<dataValidations count="${s.rules.length}">${body}</dataValidations>`, after = xml.includes('</mergeCells>') ? '</mergeCells>' : '</sheetData>';
      xml = xml.replace(after, () => after + all);
    }
    files[path] = strToU8(xml);
  });
  return zipSync(files);
}

const wide = (text: string, cols: number, s: S = {}) => [t(text, { columnSpan: cols, wrap: true, alignVertical: 'top', ...s }), ...Array.from({ length: cols - 1 }, () => null)] as SheetData[number];

/** The Excel to send a plant manager: one row per SKU with a yellow column for the plan, and a sheet for days off. */
export function skuTemplate(c: { plant: string; plantName: string; month: string; start: string | null; skus: { sku: string; name: string; uom: string; unitKg: number | null }[]; usual: Record<string, number> }): Promise<Uint8Array> {
  const { start, month } = c, span = start ? `${Number(start.slice(8))} to ${dmy(monthDays(month).at(-1)!)}` : '';
  const rows = [...c.skus].sort((a, b) => (c.usual[b.sku] ?? 0) * (b.unitKg ?? 0) - (c.usual[a.sku] ?? 0) * (a.unitKg ?? 0)), top = 5, end = top + rows.length;
  return build([
    { sheet: 'SKU plan', fillIn: true, stickyRowsCount: top, columns: [24, 52, 16, 8, 18].map((width) => ({ width })),
      data: [
        wide(`${c.plantName}: ${start ? 'revised ' : ''}production plan for ${start ? span : monthName(month)}`, 5, { fontWeight: 'bold', fontSize: 14, height: 22 }),
        wide(`Plan for: ${c.plant}, ${month}${start ? `, from ${start}` : ''}`, 5),
        wide(`Fill the yellow column with ${start ? `the quantity still to be made from ${span} only` : 'the whole month’s quantity'}, in the unit shown. A blank SKU counts as not produced. List shutdown days on the next sheet.`, 5, { height: 30 }),
        [null],
        ['SKU code', 'SKU name', start ? `Usual for ${span}` : 'Average month', 'Unit', 'Planned quantity'].map(head),
        ...rows.map((r) => [t(r.sku, { format: '@' }), t(r.name), n(Math.round(c.usual[r.sku] ?? 0), '#,##0'), t(r.uom), blank('#,##0')]),
      ],
      rules: [{ area: `E${top + 1}:E${end + 200}`, type: 'decimal', operator: 'greaterThanOrEqual', a: '0', title: 'Planned quantity', error: 'Enter a number, 0 or more.' }] },
    { sheet: 'Days off', fillIn: true, stickyRowsCount: 1, columns: [{ width: 18 }, { width: 40 }],
      data: [['Date', 'Reason'].map(head), ...Array.from({ length: 31 }, () => [blank('dd-mm-yyyy'), blank()])] },
  ]);
}

const DAYS_OF = ['Day made', 'Day entered in the system', 'Day dispatched'];
const QUESTIONS: [string, string[] | null][] = [
  ['1. What is the date in the Production sheet?', DAYS_OF], ['2. Which date does the night shift go under?', ['Day the shift starts', 'Day the shift ends', 'No night shift']],
  ['3. Are the weights net (without packing)?', ['Net', 'Gross', 'Not sure']], ['4. What runs even with no production? Give the approximate kW if known.', null],
  ['5. Anything else we should know?', null], ['6. Filled in by (name and phone or email)', null]];
const UNIT_LIST = '"CAR,NOS,PAC,KG,T"';
const excelDay = (ymd: string) => `DATE(${Number(ymd.slice(0, 4))},${Number(ymd.slice(5, 7))},${Number(ymd.slice(8))})`;

/** The Excel asking a factory for its past daily production. `periods`: the days its meter can be trusted; `until`: keep adding days to then. */
export function historyTemplate(c: { plant: string; periods: { from: string; to: string }[]; until: string | null }): Promise<Uint8Array> {
  const span = c.periods.map((p) => `${dmy(p.from)} to ${dmy(p.to)}`).join(', and '), first = c.periods[0]!.from, last = c.until ?? c.periods.at(-1)!.to;
  const bold = { fontWeight: 'bold' }, h = { fontWeight: 'bold', fontSize: 11 }, cell = (v: string) => t(v, { ...box, wrap: true, alignVertical: 'top' });
  const data: SheetData = [], rules: Rule[] = [], put = (text: string, s: S = {}) => { data.push(wide(text, 5, s)); }, gap = () => { data.push([null]); };
  put(`Haldiram ${c.plant}: daily production history`, { ...bold, fontSize: 14, height: 22 });
  put('We compare what the factory made each day with the electricity it used that day. If the two move together, your monthly production plan can be used to forecast the units you need and what to buy on IEX.', { height: 28 });
  gap(); put('Dates we need', h); put(`${span}.`, bold);
  if (c.until) put(`Send these days now. Then keep adding each day until ${dmy(c.until)}, and send the file again at the end of each month.`, { height: 28 });
  gap(); put('What to fill in (yellow columns)', h);
  put('1. Production: one row for each SKU made on each day. You can paste an SAP or ERP export here, in this column order.');
  put('2. SKU weights: each SKU once, with the net weight of one unit in kg.');
  put('3. Shutdown days: days with little or no production, such as holidays, strikes and breakdowns.');
  put('4. The questions at the bottom of this sheet.');
  gap(); put('Example (made-up numbers, do not copy)', h);
  data.push(['Date', 'SKU code', 'Quantity made', 'Unit', 'On the Production sheet'].map(head), [d(first, box), cell('FD000000000000001D'), n(469, '#,##0', box), cell('CAR'), cell('469 cartons made that day')]);
  gap();
  data.push(['SKU code', 'SKU name', 'Unit', 'Net kg', 'On the SKU weights sheet'].map(head), [cell('FD000000000000001D'), cell('Sample namkeen 200 g'), cell('CAR'), n(9.6, '0.0', box), cell('One carton: 48 packs x 0.2 kg')]);
  gap(); put('Please check before sending', h);
  put('- Use the day the goods were made, not the day they were entered or dispatched. If you only have the entry date, tell us in question 1.', { height: 28 });
  put('- Give each day separately. Weekly or monthly totals cannot be used.');
  put('- Units: CAR = carton, NOS = piece, PAC = pack, KG = kilogram, T = tonne.');
  put('- Leave out goods that were bought in or only repacked here. If you cannot separate them, tell us in question 5.');
  gap(); put('Questions (1 to 3: pick from the list)', h);
  for (const [q, options] of QUESTIONS) {
    data.push([t(q, { wrap: true, alignVertical: 'top', height: q.startsWith('4') ? 42 : 30 }), { ...(blank() as object), columnSpan: 4 } as unknown as Cell, null, null, null]);
    if (options) rules.push({ area: `B${data.length}`, type: 'list', a: `"${options.join(',')}"`, title: 'Pick from the list', error: 'Choose one of the options.' });
  }
  const dates = { type: 'date', operator: 'between', a: excelDay(first), b: excelDay(last), title: 'Check the date', error: `Use a date from ${dmy(first)} to ${dmy(last)}.` } as const;
  const units = { type: 'list', a: UNIT_LIST, title: 'Check the unit', error: 'Use CAR, NOS, PAC, KG or T.' } as const;
  return build([
    { sheet: 'Start here', fillIn: true, data, columns: [30, 26, 16, 12, 40].map((width) => ({ width })), showGridLines: false, rules },
    { sheet: 'Production', fillIn: true, stickyRowsCount: 1, columnStyleRow: 2, columns: [20, 26, 16, 10].map((width) => ({ width })),
      data: [['Date (dd-mm-yyyy)', 'SKU code', 'Quantity made', 'Unit'].map(head), [blank('dd-mm-yyyy'), blank('@'), blank('#,##0.##'), blank()]],
      rules: [{ area: 'A2:A40000', ...dates }, { area: 'C2:C40000', type: 'decimal', operator: 'greaterThanOrEqual', a: '0', title: 'Check the quantity', error: 'Enter a number, zero or more.' }, { area: 'D2:D40000', ...units }] },
    { sheet: 'SKU weights', fillIn: true, stickyRowsCount: 1, columnStyleRow: 2, columns: [26, 46, 10, 20].map((width) => ({ width })),
      data: [['SKU code', 'SKU name', 'Unit', 'Net weight of one unit (kg)'].map(head), [blank('@'), blank(), blank(), blank('#,##0.000')]],
      rules: [{ area: 'C2:C5000', ...units }, { area: 'D2:D5000', type: 'decimal', operator: 'greaterThan', a: '0', title: 'Check the weight', error: 'Enter the weight in kg, above zero.' }] },
    { sheet: 'Shutdown days', fillIn: true, stickyRowsCount: 1, columnStyleRow: 2, columns: [20, 18, 46].map((width) => ({ width })),
      data: [['Date (dd-mm-yyyy)', 'Full day or part', 'Reason'].map(head), [blank('dd-mm-yyyy'), blank(), blank()]],
      rules: [{ area: 'A2:A1000', ...dates }, { area: 'B2:B1000', type: 'list', a: '"Full day,Part of the day"', title: 'Pick from the list', error: 'Choose full day or part of the day.' }] },
  ]);
}

/** The locked month as a workbook: a summary, then a sheet for each day. */
export function planWorkbook(r: PlanResult, lock: { hash: string; at: string; by: string; note?: string | null }): Promise<Uint8Array> {
  const T = r.totals, L = r.limits, S = r.settings, bill = monthName(r.settlement.month), bold = { fontWeight: 'bold' }, rs = '#,##0', mwh = '#,##0.000';
  const pair = (k: string, v: Cell, note?: string) => [t(k), v, note ? t(note) : null], title = (s: string) => [t(s, { ...bold, fontSize: 11 })];
  const share = (x: number | null) => n(x ?? 0, '0.0%');
  const data: SheetData = [
    [t(`${r.plantName} (${r.plant}): IEX day-ahead bid plan for ${monthName(r.month)}`, { ...bold, fontSize: 14 })],
    [t('Planning figures from the locked plan. Check them against the day-ahead forecast before each day.', { ...bold, textColor: C.warn })],
    [t(`Locked by ${lock.by}, ${lock.at}. Plan ${lock.hash}${r.revision ? `, revision ${r.revision.no} from ${dmy(r.revision.from)}` : ''}`)], [null],
    ...(lock.note ? [title('Strategy note'), [t('Written by Claude from the figures in this plan. The bids come from the optimiser, not from the note.', { textColor: C.warn })],
      ...lock.note.split('\n').filter((x) => x.trim()).map((x) => [t(x.replace(/\*\*/g, '').trim(), /^[A-Z][A-Za-z ]+:$/.test(x.trim()) ? bold : undefined)]), [null]] : []),
    title('Totals'), pair('Season', t(r.season[0]!.toUpperCase() + r.season.slice(1))), pair('Working days', n(T.workDays, '0')), pair('Forecast consumption (MWh)', n(T.loadMwh, mwh)),
    pair('OA solar (MWh, P50)', n(T.solarMwh, mwh)), pair('IEX to buy, at the bid point (MWh)', n(T.bidMwh, mwh)), pair('IEX reaching the meter (MWh)', n(T.deliveredMwh, mwh)),
    pair('Settled in the bill for', t(bill)), pair(`Forecast consumption, ${bill} (MWh)`, n(T.settleLoadMwh, mwh)), pair(`Share of the ${bill} bill met by IEX`, share(T.replacedPct)),
    pair(`Grid units left on the ${bill} bill (MWh)`, n(T.gridMwh, mwh)), pair('Expected savings at the P50 price (₹)', n(T.savingsP50, rs)),
    pair('Savings if prices come in low, P10 (₹)', n(T.savingsP10, rs)), pair('Savings if prices come in high, P90 (₹)', n(T.savingsP90, rs)), pair('Average highest bid price (₹/MWh)', n(T.avgMaxPrice, rs)), [null],
    title('Limits (never exceeded)'), pair('NOC (MW)', L.noc_mw == null ? t('not entered') : n(L.noc_mw, '0.0##'), L.noc_valid_to ? `valid to ${dmy(L.noc_valid_to)}` : undefined),
    pair('Contract demand (kVA)', n(L.contract_kva, rs), L.contract_confirmed ? 'confirmed' : 'from the connected load in Ergos: confirm'), pair('Most in any block (MW)', n(L.block_cap_mw, '0.0##')),
    pair('Quantity buffer', share(S.quantity_buffer), 'of each ToD bucket’s consumption kept back'), pair('Price margin', share(S.price_margin), 'landed cost stays this far below the grid tariff'), pair('Price forecast', t(r.priceSource)), [null],
    title(`ToD buckets (MWh): bought in ${monthName(r.month)}, settled in the ${bill} bill on its ToD hours`),
    ['Bucket', `Consumption, ${monthName(r.month)}`, `Consumption, ${bill}`, 'OA solar', 'Cap for IEX', 'IEX planned', 'Room left', 'Grid replaced'].map(head),
    ...r.buckets.map((b) => [t(b.bucket), ...[b.loadKwh, b.settleKwh, b.solarKwh, b.capKwh, b.plannedKwh, b.headroomKwh].map((x) => n(x / 1000, mwh)), share(b.replacedPct)]), [null],
    title('Days'), ['Day', 'Kind', 'Level from', 'Consumption MWh', 'Solar MWh', 'IEX bid MWh', 'At meter MWh', 'Grid MWh', 'Bid blocks', 'Highest bid MW', 'Savings P50 (₹)', 'Low price (₹)', 'High price (₹)'].map(head),
    ...r.days.map((x) => [d(x.date), t(x.kept ? 'as bid earlier' : x.kind === 'off' ? 'off' : 'working'), t(x.source), ...[x.loadMwh, x.solarMwh, x.bidMwh, x.deliveredMwh, x.gridMwh].map((v) => n(v, mwh)), n(x.bidBlocks, '0'), n(x.peakMw, '0.0'), ...[x.savingsP50, x.savingsP10, x.savingsP90].map((v) => n(v, rs))]), [null],
    title('Checks'), ...r.checks.map((c) => [t(c.check), t(c.ok ? 'OK' : `FAILED (${c.failures})`), t(c.detail)]), [null],
    title('Assumptions'), ...r.notes.map((a) => [t(a.key.replace(/_/g, ' ')), t(a.value), t(a.source), t(a.effect)]),
  ];
  const cols = ['Block', 'Time', 'ToD bucket', 'Forecast load (MW)', 'OA solar (MW)', 'Bid quantity (MW)', 'Highest price (₹/MWh)', 'Forecast price P50 (₹/kWh)', 'Landed at P50 (₹/kWh at the meter)', 'Grid tariff avoided (₹/kWh)', 'Expected savings (₹)', 'Note'];
  const sheets: SheetSpec[] = [{ sheet: 'Summary', data, columns: [44, ...Array.from({ length: 12 }, () => 16)].map((width) => ({ width })) }];
  r.days.forEach((x, i) => {
    const g = r.blocks.slice(i * 96, i * 96 + 96), total = (k: 'loadKwh' | 'solarKwh' | 'clearedKwh') => n(g.reduce((s, b) => s + b[k], 0) / 1000, mwh, bold);
    sheets.push({ sheet: `${x.date.slice(8)} ${monthName(r.month).slice(0, 3)}`, stickyRowsCount: 3, orientation: 'landscape', columns: [7, 13, 24, 11, 10, 12, 12, 13, 15, 13, 12, 22].map((width) => ({ width })), data: [
      [t(`${r.plant}: day-ahead bid for delivery on ${dmy(x.date)}${x.kind === 'off' ? ' (day off: no bids)' : ''}${x.kept ? ' (as bid earlier)' : ''}`, { ...bold, fontSize: 12 })],
      [t(`At most ${Math.round(L.block_cap_mw * 100) / 100} MW in any block. Planning figures.`, { textColor: C.warn })], cols.map(head),
      ...g.map((b) => [n(b.block, '0'), t(blockTime(b.block)), t(b.bucket), n(b.loadKwh / BLOCK_KWH_PER_MW, '0.000'), n(b.solarKwh / BLOCK_KWH_PER_MW, '0.000'), n(b.mw, '0.0'), n(b.mw > 0 ? b.maxPrice : 0, rs), n(b.p50, '0.00'), n(b.landed, '0.00'), n(b.avoided, '0.00'), n(b.savingsP50, rs),
        b.mayNotClear ? t('may not clear if prices run high') : null]),
      [t('MWh, ₹', bold), null, null, total('loadKwh'), total('solarKwh'), total('clearedKwh'), null, null, null, null, n(x.savingsP50, rs, bold), null],
    ] });
  });
  return build(sheets);
}
