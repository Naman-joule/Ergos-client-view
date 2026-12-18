import 'server-only';
import type { Readable } from 'node:stream';
import writeXlsxFile from 'write-excel-file/node';
import type { Row, SheetData } from 'write-excel-file/node';
import { monthLabel } from './bill-month';
import type { BlockLine } from './block-rows';
import type { DayStatus, PlantDay, PlantRef } from './queries/plant-days';
import { MAX_BLOCK_DAYS, type SolarSource, type TodRow } from './queries/plant-tod';
import { blockStart } from './time';
import { withLongSheet, type XRow } from './xlsx-stream';

// The Consumption and settlement download: one Excel workbook, three sheets, every picked plant on each.
//   15-min data     each block's consumption, IEX and solar at the same time, and grid per block
//   ToD settlement  each bill's ToD windows, settled as the bill settles them
//   Day wise        each bill's settlement shared over its days
// A figure JW has no data for reads "No data available with JW"; a solar figure for a plant that source doesn't feed
// reads "-". Colours follow the app: IEX purple, solar green, grid yellow.

/** Solar that feeds a client's plants but whose readings JW doesn't receive: a column on the 15-minute sheet saying
 *  so on that client's rows ('-' on other clients'). `first` puts it before JW's own solar plants. */
const SOLAR_WITHOUT_DATA: { name: string; clientIds: number[]; first?: boolean }[] = [
  { name: 'Rooftop solar', clientIds: [1], first: true },   // Haldiram
  { name: 'Pilibhit plant', clientIds: [1] },
  { name: 'Netra Renewable Energy Pvt. Ltd.', clientIds: [1] },
];
/** The company that owns each JW solar plant (by plant id), shown above the plant's name in its column's header. */
const SOLAR_OWNER: Record<number, string> = {
  5: 'Haldiram Snacks Pvt. Ltd., Distt. Hardoi',        // HARDOI SOLAR PLANT
  6: 'Ethnic Food Manufacturing Pvt. Ltd.',             // BISALPUR SOLAR PLANT
  9: 'Sunsure Solarpark Nine Pvt. Ltd.',                // CHITRAKOOT SUNSURE
  19: 'Sunsure Solarpark Nine Pvt. Ltd.',               // CHITRAKOOT SUNSURE 2
};

export const NO_DATA = 'No data available with JW';
const DASH = '-';
/** a figure, or why there isn't one: null = JW has no data, '-' = doesn't apply (no such solar for the plant) */
type Fig = number | null | typeof DASH;

type Cell = Row[number];
type Style = Record<string, unknown>;
const C = {
  brand: '#1F5C3F', iex: '#6A55B8', solar: '#23803F', grid: '#8A6A1E', use: '#3B4A45', excess: '#A4521A',
  band: '#E3EFE7', total: '#F0F4F1', line: '#D5DDD8', muted: '#7A857F', nodata: '#9AA39E',
};
const TOD_FILL: Record<string, string> = { Peak: '#FCE9D4', Normal: '#ECEEF0', 'Off-peak': '#DDF0EE' };
const STATUS: Record<DayStatus, { text: string; color: string }> = {
  settled: { text: 'Settled', color: C.solar }, provisional: { text: 'Provisional', color: C.excess }, 'no-account': { text: 'No UPSLDC account', color: C.muted },
};
const WINDOWS_FROM: Record<NonNullable<TodRow['windowsFrom']>, string> = {
  bill: 'the DISCOM bill for the month', 'plant-bill': 'the plant’s latest DISCOM bill of the season', upsldc: 'UPSLDC’s periods for the month',
  season: 'the DISCOM’s windows for the season', oa: 'UPSLDC’s periods for the OA month',
};
const FONT = { fontFamily: 'Calibri', fontSize: 11 };
/** Excel groups digits by the computer's region, so this shows lakhs and crores on an Indian one */
const KWH = '#,##0';
const KWH2 = '#,##0.00';
/** below 0 in red: IEX and solar were more than the plant used */
const GRID2 = '#,##0.00;[Red]-#,##0.00';

const rule: Style = { bottomBorderStyle: 'thin', bottomBorderColor: C.line };
const num = (v: number, s: Style = rule, format = KWH): Cell =>
  ({ value: Math.round(v * 1000) / 1000, type: Number, format, align: 'right', ...s }) as Cell;
const noData = (s: Style = rule): Cell =>
  ({ value: NO_DATA, type: String, textColor: C.nodata, fontStyle: 'italic', fontSize: 9, align: 'center', ...s }) as Cell;
const dash = (s: Style = rule): Cell => ({ value: DASH, type: String, textColor: C.muted, align: 'center', ...s }) as Cell;
const fig = (v: Fig, s: Style = rule, format = KWH): Cell =>
  (v === DASH ? dash(s) : v == null || !Number.isFinite(v) ? noData(s) : num(v, s, format));
const txt = (v: string | null | undefined, s: Style = rule): Cell => (v ? { value: v, type: String, ...s } : { value: undefined, ...s }) as Cell;
const date = (ymd: string, s: Style = rule, format = 'dd-mm-yyyy'): Cell =>
  ({ value: new Date(`${ymd}T00:00:00Z`), type: Date, format, align: 'left', ...s }) as Cell;
const month = (ym: string, s: Style = rule) => date(`${ym}-01`, s, 'mmm yyyy');
const todCell = (name: string | null, s: Style = rule) =>
  (name ? txt(name, TOD_FILL[name] ? { ...s, backgroundColor: TOD_FILL[name] } : s) : dash(s));

interface Col { head: string; color: string; width: number; group?: string }
const span = (cell: Cell, n: number): Row => [{ ...(cell as object), columnSpan: n } as Cell, ...Array.from({ length: n - 1 }, () => null)];

/** Title, subtitle, note, a blank row, then the two header rows: groups over columns. Six rows, all frozen. */
function top(title: string, subtitle: string, note: string, cols: Col[]): SheetData {
  const groups: Row = [];
  for (let i = 0; i < cols.length;) {
    let j = i + 1;
    while (j < cols.length && cols[j]!.group === cols[i]!.group) j++;
    const g = cols[i]!.group;
    groups.push(...span({ value: g ?? undefined, type: String, fontWeight: 'bold', align: g ? 'center' : 'left', alignVertical: 'center',
      textColor: g ? C.brand : undefined, backgroundColor: C.band, height: 20 } as Cell, j - i));
    i = j;
  }
  return [
    span({ value: title, type: String, fontWeight: 'bold', fontSize: 16, textColor: C.brand, height: 26, alignVertical: 'center' } as Cell, cols.length),
    span({ value: subtitle, type: String, fontWeight: 'bold', textColor: C.use } as Cell, cols.length),
    span({ value: note, type: String, textColor: C.muted, fontSize: 10, wrap: true, alignVertical: 'top', height: 42 } as Cell, cols.length),
    [null],
    groups,
    cols.map((c) => ({ value: c.head, type: String, fontWeight: 'bold', textColor: '#FFFFFF', backgroundColor: c.color, wrap: true,
      align: 'center', alignVertical: 'center', height: 62 }) as Cell),
  ];
}
const bandRow = (text: string, n: number): Row =>
  span({ value: text, type: String, fontWeight: 'bold', textColor: C.brand, backgroundColor: C.band, height: 20, alignVertical: 'center' } as Cell, n);
const TOTAL: Style = { fontWeight: 'bold', backgroundColor: C.total, topBorderStyle: 'thin', topBorderColor: C.brand, bottomBorderStyle: 'thin', bottomBorderColor: C.brand };

const sheetOf = (sheet: string, data: SheetData, cols: Col[], stickyColumnsCount: number, showGridLines = false) => ({
  sheet, data, columns: cols.map((c) => ({ width: c.width })), stickyRowsCount: 6, stickyColumnsCount, showGridLines, orientation: 'landscape' as const,
});
type Sheet = ReturnType<typeof sheetOf>;
/** A column's total: '-' when nothing in it applies, no data when none of it is known, else the sum of what is. */
const total = (v: Fig[]): Fig => {
  const n = v.filter((x): x is number => typeof x === 'number');
  return n.length ? n.reduce((a, x) => a + x, 0) : v.length && v.every((x) => x === DASH) ? DASH : null;
};
const addUp = (rows: Fig[][]): Fig[] => (rows[0] ?? []).map((_, i) => total(rows.map((r) => r[i]!)));
/** The library types toStream for both of its uses; with no argument it resolves to a readable stream. */
const write = (sheets: Sheet[]) => (writeXlsxFile(sheets, FONT).toStream as () => Promise<Readable>)();
const dmy = (ymd: string) => ymd.split('-').reverse().join('-');

export interface PlantExportMeta { generatedAt: string }

export async function plantWorkbook({ plants, bills, range, tod, days, blocks, sources, meta }: {
  plants: PlantRef[]; bills: string[]; range: { from: string; to: string };
  tod: TodRow[]; days: PlantDay[];
  /** in the plants' order; null when the selection is too large for 15-minute data */
  blocks: BlockLine[][] | null;
  /** the solar plants feeding any of `plants` */
  sources: SolarSource[];
  meta: PlantExportMeta;
}): Promise<Readable> {
  const fed = new Set(sources.flatMap((s) => s.feeds.map((f) => f.plantId)));
  const who = plants.length === 1 ? `${plants[0]!.name}${plants[0]!.client ? ` · ${plants[0]!.client}` : ''}`
    : plants.length <= 4 ? plants.map((p) => p.name).join(', ') : `${plants.length} plants`;
  const ctx = { plants, fed, who, meta };
  const b = blockSheet(ctx, blocks, sources, range);
  const sheets = [b.sheet, todSheet(ctx, tod, bills), daySheet(ctx, days, range)];
  // the 15-minute rows are written as they're generated (lib/xlsx-stream.ts): a long range would not fit in memory
  return b.rows ? withLongSheet(sheets as unknown as { data: XRow[] }[], 0, b.rows as () => Iterable<XRow>, (s) => write(s as unknown as Sheet[])) : write(sheets);
}
/** Plant names without the first word they all share, as in "HALDIRAM A11", "Haldiram 155" → "A11", "155". */
export function shortNames(names: string[]): string[] {
  const words = names.map((n) => n.trim().split(/\s+/));
  const first = words[0]?.[0]?.toLowerCase();
  return words.every((w) => w.length > 1 && w[0]!.toLowerCase() === first) ? words.map((w) => w.slice(1).join(' ')) : names;
}
/** Solar sources grouped by owner (SOLAR_OWNER), in the order given; a source with no owner on file is a group of its own. */
function ownerGroups(sources: SolarSource[]): SolarSource[][] {
  const groups = new Map<string, SolarSource[]>();
  for (const s of sources) {
    const key = SOLAR_OWNER[s.id] ?? `#${s.id}`;
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  return [...groups.values()];
}
interface Ctx { plants: PlantRef[]; fed: Set<number>; who: string; meta: PlantExportMeta }
const subtitle = (ctx: Ctx, what: string) => `${what} · ${ctx.who} · generated ${ctx.meta.generatedAt} IST`;

// ---------------------------------------------------------------- 15-minute data

/** The 15-minute sheet's header, and its rows generated one at a time (null when the selection is too large). */
function blockSheet(ctx: Ctx, blocks: BlockLine[][] | null, sources: SolarSource[], range: { from: string; to: string }): { sheet: Sheet; rows: (() => Iterable<Row>) | null } {
  const clients = new Set(ctx.plants.map((p) => p.clientId));
  const without = SOLAR_WITHOUT_DATA.filter((s) => s.clientIds.some((c) => clients.has(c)));
  type SolarCol = { head: string; value: (p: PlantRef, line: BlockLine, k: Map<number, number>) => Fig };
  const solarCols: SolarCol[] = [
    ...without.filter((s) => s.first).map((s) => ({ head: s.name, value: (p: PlantRef) => (s.clientIds.includes(p.clientId ?? -1) ? null : DASH) })),
    ...ownerGroups(sources).map((g) => ({
      // one owner's solar plants share a column: a plant shows what it takes from any of them
      head: g.length > 1
        ? `${SOLAR_OWNER[g[0]!.id]}\nfor ${shortNames(g.flatMap((s) => s.feeds.map((f) => f.name))).join(', ')}`
        : `${SOLAR_OWNER[g[0]!.id] ? `${SOLAR_OWNER[g[0]!.id]}\n` : ''}${g[0]!.name} · for ${shortNames(g[0]!.feeds.map((f) => f.name)).join(', ')}`,
      value: (_: PlantRef, line: BlockLine, k: Map<number, number>): Fig => {
        const v = g.map((s) => k.get(s.id)).filter((i): i is number => i != null).map((i) => line.solarKwh[i] ?? null);
        return !v.length ? DASH : v.some((x) => x == null) ? null : v.reduce<number>((a, x) => a + (x ?? 0), 0);
      },
    })),
    ...without.filter((s) => !s.first).map((s) => ({ head: s.name, value: (p: PlantRef) => (s.clientIds.includes(p.clientId ?? -1) ? null : DASH) })),
  ];
  const W = 20;
  const cols: Col[] = [
    { head: 'Timestamp', color: C.brand, width: 17 }, { head: 'Date', color: C.brand, width: 12 }, { head: 'Block', color: C.brand, width: 7 },
    { head: 'ToD type', color: C.brand, width: 10 }, { head: 'Plant', color: C.brand, width: 24 },
    { head: 'Demand', color: C.use, width: W, group: 'kWh' }, { head: 'IEX purchased', color: C.iex, width: W, group: 'kWh' },
    ...solarCols.map((s) => ({ head: s.head, color: C.solar, width: 25, group: 'Solar, kWh' })),
    { head: 'Grid', color: C.grid, width: W, group: 'kWh ' },
  ];
  const data = top('Consumption and settlement · 15-minute data', subtitle(ctx, `${dmy(range.from)} to ${dmy(range.to)}`),
    'Each block as it happened: demand from the plant’s meter, IEX purchased (the quantity bought, before open-access losses), and solar as the solar plant’s meter × this plant’s share. Grid = demand − IEX − solar, in red where IEX and solar were more than the plant used. The bill settles OA power by ToD window over the month, not by block: see the ToD settlement sheet. “-”: the plant takes no power from that source.', cols);
  if (!blocks) {
    data.push(bandRow(`Too much 15-minute data for one workbook: an Excel sheet holds about ${MAX_BLOCK_DAYS.toLocaleString('en-IN')} plant-days. Pick fewer plants or a shorter range on the Consumption and settlement page.`, cols.length));
    return { sheet: sheetOf('15-min data', data, cols, 5), rows: null };
  }
  const all = blocks;
  function* rows(): Iterable<Row> {
    for (const [n, p] of ctx.plants.entries()) {
      // the plant's solar sources: source id → its index in the plant's lines
      const k = new Map(sources.filter((s) => s.feeds.some((f) => f.plantId === p.plantId)).map((s, i) => [s.id, i]));
      for (const line of all[n]!) {
        // a line above each day's first block, a darker one above each plant's first
        const s: Style = line.block !== 1 ? rule : { ...rule, topBorderStyle: 'thin', topBorderColor: line === all[n]![0] ? C.brand : C.line };
        const t = blockStart(line.block);
        yield [
          { value: new Date(`${line.date}T${t}:00Z`), type: Date, format: 'dd-mm-yyyy hh:mm', align: 'left', ...s } as Cell,
          date(line.date, s), { value: line.block, type: Number, format: '0', align: 'center', ...s } as Cell, todCell(line.tod, s), txt(p.name, s),
          fig(line.demandKwh, s, KWH2), fig(line.iexKwh, s, KWH2), ...solarCols.map((c) => fig(c.value(p, line, k), s, KWH2)), fig(line.gridKwh, s, GRID2),
        ];
      }
    }
  }
  return { sheet: sheetOf('15-min data', data, cols, 5, true), rows };
}

// ---------------------------------------------------------------- ToD settlement

const TOD_FIGURES: Col[] = [
  { head: 'IEX', color: C.iex, width: 20, group: 'OA units per UPSLDC, kWh' }, { head: 'Solar', color: C.solar, width: 20, group: 'OA units per UPSLDC, kWh' },
  { head: 'IEX', color: C.iex, width: 20, group: 'Settled after losses, kWh' }, { head: 'Solar', color: C.solar, width: 20, group: 'Settled after losses, kWh' },
  { head: 'Consumption', color: C.use, width: 20, group: 'Meter, kWh' },
  { head: 'IEX used', color: C.iex, width: 20, group: 'How consumption was met, kWh' }, { head: 'Solar used', color: C.solar, width: 20, group: 'How consumption was met, kWh' },
  { head: 'Grid', color: C.grid, width: 20, group: 'How consumption was met, kWh' },
  { head: 'Excess IEX', color: C.iex, width: 20, group: 'Settled beyond consumption, kWh' }, { head: 'Excess solar', color: C.solar, width: 20, group: 'Settled beyond consumption, kWh' },
];
/** the solar figures among TOD_FIGURES: '-' for a plant no solar feeds */
const TOD_SOLAR = [1, 3, 6, 9];
function todFigures(r: TodRow, fed: boolean): Fig[] {
  const s = r.slot, oa = r.status !== 'no-account', metered = r.daysWithMeter > 0, net = oa && metered;
  const f = (ok: boolean, v: number): Fig => (ok ? v : null);
  const out = [f(oa, s.aMwh * 1000), f(oa, s.bMwh * 1000), f(oa, s.iexKwh), f(oa, s.solarKwh), f(metered, s.demandKwh),
    f(net, s.iexUsedKwh), f(net, s.solarUsedKwh), f(net, s.gridKwh), f(net, s.excessIexKwh), f(net, s.excessSolarKwh)];
  return fed ? out : out.map((v, i) => (TOD_SOLAR.includes(i) ? DASH : v));
}
const statusText = (r: { status: DayStatus; daysWithMeter: number }) =>
  (r.daysWithMeter ? `${STATUS[r.status].text} · ${r.daysWithMeter} day${r.daysWithMeter === 1 ? '' : 's'} of meter data` : `${STATUS[r.status].text} · no meter data`);
const billsText = (bills: string[]) => (bills.length === 1 ? `${monthLabel(bills[0]!)} bill` : `${monthLabel(bills[0]!)} to ${monthLabel(bills[bills.length - 1]!)} bills`);

function todSheet(ctx: Ctx, rows: TodRow[], bills: string[]): Sheet {
  const cols: Col[] = [{ head: 'Plant', color: C.brand, width: 24 }, { head: 'Bill', color: C.brand, width: 11 }, { head: 'OA month', color: C.brand, width: 11 },
    { head: 'ToD window', color: C.brand, width: 14 }, { head: 'ToD type', color: C.brand, width: 10 }, { head: 'Hours a day', color: C.brand, width: 8 }, ...TOD_FIGURES];
  const data = top('Consumption and settlement · ToD settlement', subtitle(ctx, billsText(bills)),
    'Each bill settles the OA month’s IEX and solar against the next month’s consumption, one ToD window at a time, IEX first. What one window leaves over can’t be used in another. Provisional: the consumption month is still running. Whole bills are shown, whatever dates were picked. “-”: no solar feeds the plant.', cols);
  for (const p of ctx.plants) {
    const fed = ctx.fed.has(p.plantId);
    for (const bill of bills) {
      const mine = rows.filter((r) => r.plantId === p.plantId && r.bill === bill);
      if (!mine.length) continue;
      const r0 = mine[0]!;
      data.push(bandRow(`${p.name} · ${monthLabel(bill)} bill · OA month ${monthLabel(r0.oaMonth)} · ${statusText(r0)} · ${r0.windowsFrom ? `ToD windows from ${WINDOWS_FROM[r0.windowsFrom]}` : 'no ToD windows on file, so the whole day is one row'}`, cols.length));
      const figs = mine.map((r) => todFigures(r, fed));
      mine.forEach((r, i) => data.push([txt(p.name), month(bill), month(r.oaMonth), txt(r.slot.slot === 'other' ? 'No ToD window' : r.slot.slot), todCell(r.slot.name ?? null),
        num(r.slot.hours, rule, '0.##'), ...figs[i]!.map((v) => fig(v))]));
      data.push([txt(`Total · ${p.name}`, TOTAL), ...Array.from({ length: 4 }, () => txt(null, TOTAL)), num(mine.reduce((a, r) => a + r.slot.hours, 0), TOTAL, '0.##'),
        ...addUp(figs).map((v) => fig(v, TOTAL))]);
      data.push([null]);
    }
  }
  return sheetOf('ToD settlement', data, cols, 1);
}

// ---------------------------------------------------------------- day wise

const DAY_FIGURES: Col[] = [
  { head: 'Consumption', color: C.use, width: 20, group: 'Meter, kWh' },
  { head: 'IEX settled', color: C.iex, width: 20, group: 'Settled after losses, kWh' }, { head: 'Solar settled', color: C.solar, width: 20, group: 'Settled after losses, kWh' },
  { head: 'Grid', color: C.grid, width: 20, group: 'After settlement, kWh' }, { head: 'Excess IEX', color: C.iex, width: 20, group: 'After settlement, kWh' }, { head: 'Excess solar', color: C.solar, width: 20, group: 'After settlement, kWh' },
];
const dayFigures = (d: PlantDay, fed: boolean): Fig[] =>
  [d.consumptionKwh, d.iexKwh, fed ? d.solarKwh : DASH, d.gridKwh, d.excessIexKwh, fed ? d.excessSolarKwh : DASH];

function daySheet(ctx: Ctx, days: PlantDay[], range: { from: string; to: string }): Sheet {
  const cols: Col[] = [{ head: 'Date', color: C.brand, width: 17 }, { head: 'Plant', color: C.brand, width: 24 }, { head: 'Bill', color: C.brand, width: 11 },
    { head: 'OA month', color: C.brand, width: 11 }, { head: 'Status', color: C.brand, width: 18 }, ...DAY_FIGURES];
  const data = top('Consumption and settlement · Day wise', subtitle(ctx, `${dmy(range.from)} to ${dmy(range.to)}`),
    'Each bill’s ToD settlement shared over its days: IEX and solar evenly, grid and excess by each day’s shortfall or surplus. A whole month’s days add up to the bill. In a month still running each day counts only its share of the OA units, so excess here is less than on the ToD settlement sheet. “-”: no solar feeds the plant.', cols);
  const lead = (label: string): Cell[] => [txt(label, TOTAL), ...Array.from({ length: 4 }, () => txt(null, TOTAL))];
  const perPlant: Fig[][] = [];
  for (const p of ctx.plants) {
    const fed = ctx.fed.has(p.plantId);
    const mine = days.filter((d) => d.plantId === p.plantId);
    data.push(bandRow(`${p.name}${p.client ? ` · ${p.client}` : ''}`, cols.length));
    if (!mine.length) { data.push([txt(null), txt(p.name), txt(null), txt(null), txt(null), ...DAY_FIGURES.map(() => noData())], [null]); continue; }
    const figs = mine.map((d) => dayFigures(d, fed));
    mine.forEach((d, i) => data.push([date(d.date, rule, 'ddd dd-mm-yyyy'), txt(p.name), month(d.bill), month(d.oaMonth),
      txt(STATUS[d.status].text, { ...rule, textColor: STATUS[d.status].color }), ...figs[i]!.map((v) => fig(v))]));
    const t = addUp(figs);
    perPlant.push(t);
    data.push([...lead(`Total · ${p.name}`), ...t.map((v) => fig(v, TOTAL))], [null]);
  }
  if (ctx.plants.length > 1 && perPlant.length) data.push([...lead('All plants'), ...addUp(perPlant).map((v) => fig(v, TOTAL))]);
  return sheetOf('Day wise', data, cols, 2);
}
