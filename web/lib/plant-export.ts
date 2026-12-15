import 'server-only';
import type { Readable } from 'node:stream';
import writeXlsxFile from 'write-excel-file/node';
import type { Row, SheetData } from 'write-excel-file/node';
import { addMonths, monthLabel } from './bill-month';
import type { BlockRow } from './block-rows';
import type { DayStatus, PlantDay, PlantRef } from './queries/plant-days';
import type { TodRow } from './queries/plant-tod';
import { sheetNames } from './sheet-names';
import { blockEnd, blockStart } from './time';

// The Overview's download for several plants: one Excel workbook (plantWorkbook). With more than one plant it opens on
// "All plants ToD" and "All plants Daily"; then each plant has its sheets together:
//   "<plant> ToD"     each bill's ToD windows, settled as the bill settles them
//   "<plant> Daily"   each bill's settlement shared over its days
//   "<plant> 15-min"  15-minute IEX, solar and consumption as recorded, nothing settled
// Colours follow the app: IEX purple, solar green, grid yellow.

type Cell = Row[number];
type Style = Record<string, unknown>;
const C = {
  brand: '#1F5C3F', iex: '#6A55B8', solar: '#23803F', grid: '#8A6A1E', use: '#3B4A45', excess: '#A4521A',
  band: '#E3EFE7', total: '#F0F4F1', line: '#D5DDD8', muted: '#5F6B65',
};
const TOD_FILL: Record<string, string> = { Peak: '#FCE9D4', Normal: '#ECEEF0', 'Off-peak': '#DDF0EE' };
const STATUS: Record<DayStatus, { text: string; color: string }> = {
  settled: { text: 'Settled', color: C.solar }, provisional: { text: 'Provisional', color: C.excess }, 'no-account': { text: 'No UPSLDC account yet', color: C.muted },
};
const WINDOWS_FROM: Record<NonNullable<TodRow['windowsFrom']>, string> = {
  bill: 'the DISCOM bill for the month', 'plant-bill': 'the plant’s latest DISCOM bill of the season', upsldc: 'UPSLDC’s periods for the month',
  season: 'the DISCOM’s windows for the season', oa: 'UPSLDC’s periods for the OA month',
};
const FONT = { fontFamily: 'Calibri', fontSize: 11 };
/** Excel groups digits by the computer's region, so this shows lakhs and crores on an Indian one */
const KWH = '#,##0';

const rule: Style = { bottomBorderStyle: 'thin', bottomBorderColor: C.line };
const num = (v: number | null | undefined, s: Style = rule, format = KWH): Cell =>
  (v == null || !Number.isFinite(v) ? { value: undefined, ...s } : { value: Math.round(v * 1000) / 1000, type: Number, format, align: 'right', ...s }) as Cell;
const txt = (v: string | null | undefined, s: Style = rule): Cell => (v ? { value: v, type: String, ...s } : { value: undefined, ...s }) as Cell;
const date = (ymd: string | null, s: Style = rule, format = 'dd mmm yyyy'): Cell =>
  (ymd ? { value: new Date(`${ymd}T00:00:00Z`), type: Date, format, align: 'left', ...s } : { value: undefined, ...s }) as Cell;
const month = (ym: string, s: Style = rule) => date(`${ym}-01`, s, 'mmm yyyy');
const todCell = (name: string | null, s: Style = rule) => txt(name, name && TOD_FILL[name] ? { ...s, backgroundColor: TOD_FILL[name] } : s);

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
    span({ value: note, type: String, textColor: C.muted, fontSize: 10, wrap: true, alignVertical: 'top', height: 30 } as Cell, cols.length),
    [null],
    groups,
    cols.map((c) => ({ value: c.head, type: String, fontWeight: 'bold', textColor: '#FFFFFF', backgroundColor: c.color, wrap: true,
      align: 'center', alignVertical: 'center', height: 34 }) as Cell),
  ];
}
const bandRow = (text: string, n: number): Row =>
  span({ value: text, type: String, fontWeight: 'bold', textColor: C.brand, backgroundColor: C.band, height: 20, alignVertical: 'center' } as Cell, n);
const TOTAL: Style = { fontWeight: 'bold', backgroundColor: C.total, topBorderStyle: 'thin', topBorderColor: C.brand, bottomBorderStyle: 'thin', bottomBorderColor: C.brand };

const sheetOf = (sheet: string, data: SheetData, cols: Col[], stickyColumnsCount: number, showGridLines = false) => ({
  sheet, data, columns: cols.map((c) => ({ width: c.width })), stickyRowsCount: 6, stickyColumnsCount, showGridLines, orientation: 'landscape' as const,
});
/** Sum of the figures there are; null when there are none */
const sum = (a: (number | null)[]) => (a.some((v) => v != null) ? a.reduce<number>((x, v) => x + (v ?? 0), 0) : null);
const addUp = (rows: (number | null)[][]) => (rows[0] ?? []).map((_, i) => sum(rows.map((r) => r[i]!)));
/** The library types toStream for both of its uses; with no argument it resolves to a readable stream. */
const write = (sheets: Sheet[]) => (writeXlsxFile(sheets, FONT).toStream as () => Promise<Readable>)();

export interface PlantExportMeta { generatedAt: string }
type Sheet = ReturnType<typeof sheetOf>;
/** One kind of sheet: the plants' together (null for a single plant), and each plant's, in the plants' order */
interface SheetSet { all: Sheet | null; each: Sheet[] }

export async function plantWorkbook({ plants, bills, range, tod, days, blocks, meta }: {
  plants: PlantRef[]; bills: string[]; range: { from: string; to: string };
  tod: TodRow[]; days: PlantDay[];
  /** in the plants' order; null leaves the 15-minute sheets out */
  blocks: { bill: string; rows: BlockRow[] }[][] | null;
  meta: PlantExportMeta;
}): Promise<Readable> {
  const names = sheetNames(plants.map((p) => p.name), ['All plants'], 31 - ' 15-min'.length);
  const a = todSheets(plants, names, tod, bills, meta), b = dailySheets(plants, names, days, range, meta);
  const c = blocks ? blockSheets(plants, names, blocks, bills, meta) : null;
  return write([a.all, b.all, ...plants.flatMap((_, i) => [a.each[i]!, b.each[i]!, c?.[i] ?? null])].filter((s): s is Sheet => s != null));
}

// ---------------------------------------------------------------- ToD settlement

const TOD_FIGURES: Col[] = [
  { head: 'IEX', color: C.iex, width: 13, group: 'OA units per UPSLDC, kWh' }, { head: 'Solar', color: C.solar, width: 13, group: 'OA units per UPSLDC, kWh' },
  { head: 'IEX', color: C.iex, width: 13, group: 'Settled after losses, kWh' }, { head: 'Solar', color: C.solar, width: 13, group: 'Settled after losses, kWh' },
  { head: 'Consumption', color: C.use, width: 14, group: 'Meter, kWh' },
  { head: 'IEX used', color: C.iex, width: 13, group: 'How consumption was met, kWh' }, { head: 'Solar used', color: C.solar, width: 13, group: 'How consumption was met, kWh' },
  { head: 'Grid', color: C.grid, width: 13, group: 'How consumption was met, kWh' },
  { head: 'Excess IEX', color: C.iex, width: 13, group: 'Settled beyond consumption, kWh' }, { head: 'Excess solar', color: C.solar, width: 13, group: 'Settled beyond consumption, kWh' },
];
function todFigures(r: TodRow): (number | null)[] {
  const s = r.slot, oa = r.status !== 'no-account', metered = r.daysWithMeter > 0, net = oa && metered;
  const f = (ok: boolean, v: number) => (ok ? v : null);
  return [f(oa, s.aMwh * 1000), f(oa, s.bMwh * 1000), f(oa, s.iexKwh), f(oa, s.solarKwh), f(metered, s.demandKwh),
    f(net, s.iexUsedKwh), f(net, s.solarUsedKwh), f(net, s.gridKwh), f(net, s.excessIexKwh), f(net, s.excessSolarKwh)];
}
const statusText = (r: { status: DayStatus; daysWithMeter: number }) =>
  (r.daysWithMeter ? `${STATUS[r.status].text} · ${r.daysWithMeter} day${r.daysWithMeter === 1 ? '' : 's'} of meter data` : `${STATUS[r.status].text} · no meter data`);
const billsText = (bills: string[]) => (bills.length === 1 ? `${monthLabel(bills[0]!)} bill` : `${monthLabel(bills[0]!)} to ${monthLabel(bills[bills.length - 1]!)} bills`);
const TOD_NOTE = 'Each bill settles the OA month’s IEX and solar against the next month’s consumption, one ToD window at a time, IEX first. What one window leaves over can’t be used in another. Provisional: the consumption month is still running.';

function todSheets(plants: PlantRef[], names: string[], rows: TodRow[], bills: string[], meta: PlantExportMeta): SheetSet {
  const cols: Col[] = [{ head: 'Bill', color: C.brand, width: 12 }, { head: 'ToD window', color: C.brand, width: 15 }, { head: 'ToD', color: C.brand, width: 11 },
    { head: 'Hours a day', color: C.brand, width: 9 }, ...TOD_FIGURES];
  const of = (id: number, bill: string) => rows.filter((r) => r.plantId === id && r.bill === bill);
  let summary: Sheet | null = null;
  const each = plants.map((p, i) => {
    const data = top(p.name, `ToD settlement · ${billsText(bills)}${p.client ? ` · ${p.client}` : ''} · generated ${meta.generatedAt} IST`, TOD_NOTE, cols);
    for (const bill of bills) {
      const mine = of(p.plantId, bill);
      if (!mine.length) continue;
      const r0 = mine[0]!;
      data.push(bandRow(`${monthLabel(bill)} bill · OA month ${monthLabel(r0.oaMonth)} · ${statusText(r0)} · ${r0.windowsFrom ? `windows from ${WINDOWS_FROM[r0.windowsFrom]}` : 'no ToD windows on file, so the whole day is one row'}`, cols.length));
      for (const r of mine) data.push([month(bill), txt(r.slot.slot === 'other' ? 'No ToD window' : r.slot.slot), todCell(r.slot.name ?? null), num(r.slot.hours, rule, '0.##'), ...todFigures(r).map((v) => num(v))]);
      data.push([txt('Total', TOTAL), txt(null, TOTAL), txt(null, TOTAL), num(mine.reduce((a, r) => a + r.slot.hours, 0), TOTAL, '0.##'), ...addUp(mine.map(todFigures)).map((v) => num(v, TOTAL))]);
      data.push([null]);
    }
    return sheetOf(`${names[i]} ToD`, data, cols, 2);
  });
  if (plants.length > 1) {
    const ac: Col[] = [{ head: 'Plant', color: C.brand, width: 30 }, { head: 'Client', color: C.brand, width: 22 }, { head: 'Status', color: C.brand, width: 23 },
      { head: 'Days of meter data', color: C.brand, width: 11 }, ...TOD_FIGURES];
    const data = top('All plants', `ToD settlement · ${billsText(bills)} · generated ${meta.generatedAt} IST`,
      `${TOD_NOTE} Plants with no UPSLDC account show consumption only. Each plant’s ToD windows are on its own ToD sheet.`, ac);
    for (const bill of bills) {
      data.push(bandRow(`${monthLabel(bill)} bill · OA month ${monthLabel(addMonths(bill, -1))}`, ac.length));
      const totals: (number | null)[][] = [];
      for (const p of plants) {
        const mine = of(p.plantId, bill);
        if (!mine.length) continue;
        const t = addUp(mine.map(todFigures)); totals.push(t);
        const st = STATUS[mine[0]!.status];
        data.push([txt(p.name), txt(p.client), txt(st.text, { ...rule, textColor: st.color }), num(mine[0]!.daysWithMeter), ...t.map((v) => num(v))]);
      }
      data.push([txt('All plants', TOTAL), txt(null, TOTAL), txt(null, TOTAL), txt(null, TOTAL), ...addUp(totals).map((v) => num(v, TOTAL))], [null]);
    }
    summary = sheetOf('All plants ToD', data, ac, 1);
  }
  return { all: summary, each };
}

// ---------------------------------------------------------------- 15-minute blocks

function blockSheets(plants: PlantRef[], names: string[], blocks: { bill: string; rows: BlockRow[] }[][], bills: string[], meta: PlantExportMeta): Sheet[] {
  const one = bills.length === 1;
  const oaGroup = one ? `OA month · ${monthLabel(addMonths(bills[0]!, -1))}` : 'OA month (the month before the bill)';
  const useGroup = one ? `Consumption month · ${monthLabel(bills[0]!)}` : 'Consumption month (the bill’s month)';
  const cols: Col[] = [{ head: 'Bill', color: C.brand, width: 11 }, { head: 'Block', color: C.brand, width: 7 }, { head: 'Time', color: C.brand, width: 14 },
    { head: 'ToD window', color: C.brand, width: 14 }, { head: 'ToD', color: C.brand, width: 10 },
    { head: 'Date', color: C.brand, width: 13, group: oaGroup }, { head: 'IEX bought, kWh', color: C.iex, width: 15, group: oaGroup }, { head: 'Solar generated, kWh', color: C.solar, width: 15, group: oaGroup },
    { head: 'Date', color: C.brand, width: 13, group: useGroup }, { head: 'Consumption, kWh', color: C.use, width: 18, group: useGroup }];
  const times = Array.from({ length: 96 }, (_, i) => `${blockStart(i + 1)} – ${blockEnd(i + 1)}`);
  const F = '#,##0.00';
  return plants.map((p, i) => {
    const mine = blocks[i]!;
    const all = mine.flatMap((b) => b.rows);
    const noSolar = all.every((r) => r.solarKwh == null);
    const data = top(p.name, `15-minute blocks · ${billsText(bills)}${p.client ? ` · ${p.client}` : ''} · generated ${meta.generatedAt} IST`,
      `Recorded figures, not settled: OA power settles by ToD window over the month (see this plant’s ToD sheet). IEX and solar are before transmission and wheeling losses. Blank: no reading.${noSolar ? ' No solar generation is recorded for this plant.' : ''}`, cols);
    data.push([txt('Total', TOTAL), ...Array.from({ length: 5 }, () => txt(null, TOTAL)), num(sum(all.map((r) => r.iexKwh)), TOTAL), num(sum(all.map((r) => r.solarKwh)), TOTAL),
      txt(null, TOTAL), num(sum(all.map((r) => r.consumptionKwh)), TOTAL)]);
    for (const { bill, rows } of mine) {
      for (const r of rows) {
        // a line above each day's first block
        const s: Style = r.block === 1 ? { topBorderStyle: 'thin', topBorderColor: C.brand } : {};
        data.push([month(bill, s), num(r.block, { ...s, align: 'center' }, '0'), txt(times[r.block - 1], s), txt(r.window, s), todCell(r.tod, s),
          date(r.oaDate, s), num(r.iexKwh, s, F), num(r.solarKwh, s, F), date(r.consumptionDate, s), num(r.consumptionKwh, s, F)]);
      }
    }
    return { ...sheetOf(`${names[i]} 15-min`, data, cols, 3, true), stickyRowsCount: 7 };
  });
}

// ---------------------------------------------------------------- daily

const DAY_FIGURES: Col[] = [
  { head: 'Consumption', color: C.use, width: 14, group: 'Meter, kWh' },
  { head: 'IEX settled', color: C.iex, width: 13, group: 'Settled after losses, kWh' }, { head: 'Solar settled', color: C.solar, width: 13, group: 'Settled after losses, kWh' },
  { head: 'Grid', color: C.grid, width: 13, group: 'After settlement, kWh' }, { head: 'Excess IEX', color: C.iex, width: 13, group: 'After settlement, kWh' }, { head: 'Excess solar', color: C.solar, width: 13, group: 'After settlement, kWh' },
];
const dayFigures = (d: PlantDay) => [d.consumptionKwh, d.iexKwh, d.solarKwh, d.gridKwh, d.excessIexKwh, d.excessSolarKwh];
const DAY_NOTE = 'The bill’s ToD settlement shared over its days: IEX and solar evenly, grid and excess by each day’s shortfall or surplus. A whole month’s days add up to the bill. Provisional days count only their own share of the OA units, so a running month shows less excess here than on the ToD sheet, which sets the whole OA month against the days so far.';

function dailySheets(plants: PlantRef[], names: string[], days: PlantDay[], range: { from: string; to: string }, meta: PlantExportMeta): SheetSet {
  const when = `${range.from.split('-').reverse().join('-')} to ${range.to.split('-').reverse().join('-')}`;
  const cols: Col[] = [{ head: 'Date', color: C.brand, width: 14 }, { head: 'Bill', color: C.brand, width: 12 }, { head: 'OA month', color: C.brand, width: 12 }, { head: 'Status', color: C.brand, width: 23 }, ...DAY_FIGURES];
  let summary: Sheet | null = null;
  const totalRow = (label: string, f: (number | null)[], lead: number): Row => [txt(label, TOTAL), ...Array.from({ length: lead - 1 }, () => txt(null, TOTAL)), ...f.map((v) => num(v, TOTAL))];
  const each = plants.map((p, i) => {
    const data = top(p.name, `Daily consumption and settlement · ${when}${p.client ? ` · ${p.client}` : ''} · generated ${meta.generatedAt} IST`, DAY_NOTE, cols);
    const mine = days.filter((d) => d.plantId === p.plantId);
    for (const d of mine) data.push([date(d.date, rule, 'ddd dd mmm yyyy'), month(d.bill), month(d.oaMonth), txt(STATUS[d.status].text, { ...rule, textColor: STATUS[d.status].color }), ...dayFigures(d).map((v) => num(v))]);
    if (mine.length) data.push(totalRow('Total', addUp(mine.map(dayFigures)), 4));
    return sheetOf(`${names[i]} Daily`, data, cols.map((c, k) => (k ? c : { ...c, width: 17 })), 1);
  });
  if (plants.length > 1) {
    const ac: Col[] = [{ head: 'Plant', color: C.brand, width: 30 }, { head: 'Client', color: C.brand, width: 22 }, ...DAY_FIGURES];
    const data = top('All plants', `Daily consumption and settlement · ${when} · generated ${meta.generatedAt} IST`, `${DAY_NOTE} Plants with no UPSLDC account show consumption only.`, ac);
    const totals = plants.map((p) => { const m = days.filter((d) => d.plantId === p.plantId).map(dayFigures); return m.length ? addUp(m) : DAY_FIGURES.map(() => null); });
    plants.forEach((p, i) => data.push([txt(p.name), txt(p.client), ...totals[i]!.map((v) => num(v))]));
    data.push(totalRow('All plants', addUp(totals), 2));
    summary = sheetOf('All plants Daily', data, ac, 1);
  }
  return { all: summary, each };
}
