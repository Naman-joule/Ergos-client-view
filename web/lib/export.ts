import 'server-only';
import writeXlsxFile from 'write-excel-file/node';
import type { Row, SheetData } from 'write-excel-file/node';
import { blockEnd, blockStart } from './time';
import { todName } from './tod';
import type { HistoryData } from './queries/history';
import type { BillingData, BillSummary } from './queries/billing';
import type { IexData, IexRangeData, IexRow } from './queries/iex';
import type { PlantMonthLoad } from './queries/plant-load';
import type { ExcessBill, SettlementData } from './queries/settlement';
import { STU_LOSS, WHEELING_LOSS, periodLabel, pctLabel, type SettlementFigures } from './settled';
import { monthLabel } from './bill-month';
import type { DiscomBill } from './queries/bill-reading';
import { SOLAR_CHARGE_SHARE, SOLAR_GEN_RATE, SOLAR_STU_RATE, SOLAR_WHEELING_RATE, edRate, type BillHeaderIn } from './bill-savings';
import { CSS_RATE } from './settled';
import { fyLabel, fyRange, type AnnualSummary } from './annual';

// Excel exports. Today's export and History's download are the same workbook (a one-day range for Today),
// built from loadHistory(..., { detail: true }), so the file always matches what the pages show.
//   Block-wise: every 15-minute block with data (energy in kWh for the block, rates in ₹/kWh)
//   Day-wise:   one row per day in the range, with energy costs
//   ToD-wise:   each day's ToD periods, then the periods summed over the range

const H = (v: string) => ({ value: v, fontWeight: 'bold' as const, backgroundColor: '#E8EEF2', wrap: true });
const n = (v: number | null | undefined, format = '#,##0') => (v == null || !Number.isFinite(v) ? null : { value: v, type: Number, format });
const n0 = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? 0 : v);
const kwh = (v: number | null | undefined) => n(v, '#,##0.00');
const rate = (v: number | null | undefined) => n(v, '0.0000');
const rs = (v: number | null | undefined) => n(v, '#,##0.00');
const d = (ymd: string) => ({ value: new Date(`${ymd}T00:00:00Z`), type: Date, format: 'dd-mmm-yyyy' });
const t = (v: string | null | undefined) => (v == null ? null : { value: v, type: String });

export interface ExportMeta { plant: string; client: string; from: string; to: string; generatedAt: string }

export async function historyWorkbook(data: HistoryData, meta: ExportMeta): Promise<Buffer> {
  const title: Row = [t(`${meta.plant} (${meta.client}) · ${meta.from} to ${meta.to} · generated ${meta.generatedAt} IST · ergOS client view`)];
  const note: Row = [t('IEX settles first, then solar and banking; grid is the remainder. Grid cost = grid kWh × DISCOM ToD rate for the plant’s voltage + FPPCA (energy charges only).')];

  // ---- Block-wise
  const blocks: SheetData = [title, note, [], [
    H('Date'), H('Block'), H('From'), H('To'), H('ToD period'), H('Demand kWh'), H('Power exchange bought kWh'), H('Power exchange used kWh'),
    H('Solar generated kWh'), H('Solar used kWh'), H('Banking kWh'), H('Grid kWh'), H('Surplus solar kWh'),
    H('IEX landed ₹/kWh'), H('Grid ₹/kWh'), H('Solar ₹/kWh'),
  ]];
  for (const b of data.blocks ?? []) {
    blocks.push([d(b.date), n(b.block), t(blockStart(b.block)), t(blockEnd(b.block)), t(b.tod ? todName(b.tod) : null),
      kwh(b.demandKwh), kwh(b.iexKwh), kwh(b.iexUsedKwh), kwh(b.solarKwh), kwh(b.solarUsedKwh), kwh(b.bankKwh), kwh(b.gridKwh), kwh(b.surplusKwh),
      rate(b.iexRate), rate(b.gridRate), rate(b.solarRate)]);
  }

  // ---- Day-wise
  const days: SheetData = [title, note, [], [
    H('Date'), H('Blocks with data'), H('Demand kWh'), H('Power exchange bought kWh'), H('Power exchange used kWh'), H('Solar generated kWh'),
    H('Solar used kWh'), H('Banking kWh'), H('Grid kWh'), H('Surplus solar kWh'), H('Peak demand kW'), H('Peak at'),
    H('IEX landed ₹/kWh'), H('Exchange cost ₹'), H('Grid cost ₹'), H('Solar cost ₹'), H('Total bill ₹'), H('Average ₹/kWh'),
  ]];
  const dayRow = (label: Row[number], x: HistoryData['totals'] | HistoryData['days'][number], peakAt: string | null): Row => [
    label, n(x.blocks), kwh(x.demandKwh), kwh(x.iexKwh), kwh(x.iexUsedKwh), kwh(x.solarKwh), kwh(x.solarUsedKwh), kwh(x.bankKwh),
    kwh(x.gridKwh), kwh(x.surplusKwh), n(Math.round(x.peakKw)), t(peakAt), rate(x.landedRate), rs(x.exchangeCostRs), rs(x.gridCostRs),
    rs(x.solarCostRs), rs(x.totalCostRs), rate(x.demandKwh ? x.totalCostRs / x.demandKwh : null),
  ];
  for (const day of data.days) days.push(dayRow(d(day.date), day, day.peakBlock ? blockEnd(day.peakBlock) : null));
  const tt = data.totals;
  days.push([], dayRow({ value: 'Total', type: String, fontWeight: 'bold' },
    tt, tt.peakDate && tt.peakBlock ? `${tt.peakDate} ${blockEnd(tt.peakBlock)}` : null));

  // ---- ToD-wise
  const tod: SheetData = [title, note, [], [
    H('Date'), H('ToD period'), H('From'), H('To'), H('Hours'), H('Demand kWh'), H('Power exchange kWh'), H('Solar used kWh'),
    H('Banking kWh'), H('Grid kWh'), H('Surplus solar kWh'), H('Supply kWh'), H('Energy cost ₹'), H('Average ₹/kWh'), H('Balance'),
  ]];
  const part = (r: NonNullable<HistoryData['todByDay']>[number], key: string) => (r.stats.parts.find((p) => p.key === key)?.mwh ?? 0) * 1000;
  let totalsStarted = false;
  for (const r of data.todByDay ?? []) {
    if (r.date === null && !totalsStarted) { tod.push([], [{ value: `All days (${data.todDays})`, type: String, fontWeight: 'bold' }]); totalsStarted = true; }
    const s = r.stats;
    tod.push([r.date ? d(r.date) : t('All days'), t(s.label), t(s.from), t(s.to), n(s.hours, '0.00'),
      kwh(s.demand * 1000), kwh(part(r, 'iex')), kwh(part(r, 'solar')), kwh(part(r, 'bank')), kwh(part(r, 'grid')), kwh(part(r, 'surplus')),
      kwh(s.supply * 1000), rs(s.cost), rate(s.avgPrice),
      t(s.balance.kind === 'balanced' ? 'Balanced' : s.balance.kind === 'excess' ? `${(s.balance.mwh * 1000).toFixed(0)} kWh over` : s.balance.kind === 'short' ? `${(s.balance.mwh * 1000).toFixed(0)} kWh short` : '—')]);
  }
  if (!data.todByDay?.length) tod.push([t('No DISCOM ToD schedule was found for this plant and range.')]);

  const widths = (first: number, rest: number, count: number) => [{ width: first }, ...Array.from({ length: count }, () => ({ width: rest }))];
  return writeXlsxFile([
    { sheet: 'Block-wise', data: blocks, stickyRowsCount: 4, columns: widths(13, 14, 15) },
    { sheet: 'Day-wise', data: days, stickyRowsCount: 4, columns: widths(13, 14, 17) },
    { sheet: 'ToD-wise', data: tod, stickyRowsCount: 4, columns: widths(13, 14, 14) },
  ], { fontFamily: 'Calibri', fontSize: 11 }).toBuffer();
}

// ---------------------------------------------------------------------------- Energy → Settlement
// The tab's own figures (loadSettlement): OA units from UPSLDC, settled after STU and wheeling losses, against the
// consumption month's metered kWh, by ToD window of the DISCOM's bill and by UPSLDC time period, plus the block
// profile behind the Average day chart.

const SLOT_NAME: Record<string, string> = { 'off-peak': 'Off-peak', normal: 'Normal', peak: 'Peak', other: 'No ToD window' };
const WINDOWS_FROM: Record<SettlementData['windowsFrom'], string> = { tariff: 'the DISCOM tariff ToD on file', bill: 'the DISCOM bill for the month', 'plant-bill': 'the plant’s latest DISCOM bill of the season',
  upsldc: 'UPSLDC’s time periods for the month', season: 'the DISCOM’s windows for the season', oa: 'the OA month’s UPSLDC periods' };

export async function settlementWorkbook(x: SettlementData, history: ExcessBill[], meta: { plant: string; client: string; generatedAt: string }): Promise<Buffer> {
  const oa = monthLabel(x.oaMonth), use = monthLabel(x.consumptionMonth), issue = monthLabel(x.issueMonth);
  const s = x.settlement;
  const title: Row = [t(`${meta.plant} (${meta.client}) · ${use} bill settlement · generated ${meta.generatedAt} IST · ergOS client view`)];
  const note: Row = [t(`OA month ${oa} (UPSLDC energy account: A = IEX, B = solar) → consumption month ${use} (meter, ${x.days.withData} days with data${x.days.partial ? `, up to ${x.days.to}` : ''}) → bill issued ${issue}. ToD windows from ${WINDOWS_FROM[x.windowsFrom]}. `
    + `Settled = units × (1 − ${pctLabel(STU_LOSS)} STU) × (1 − ${pctLabel(WHEELING_LOSS)} wheeling). Base kVAh = settled ÷ PF ${s.pf}. `
    + `Settled per ToD window (periods in a window net): grid = max(0, consumption − settled), excess = max(0, settled − consumption), split IEX first `
    + `(excess IEX = max(0, IEX − consumption)). Excess IEX ₹ = kWh × ${x.iex?.rate != null ? x.iex.rate.toFixed(4) : 'the IEX rate'} (IEX cost ÷ IEX settled kWh + ₹0.49 CSS).`)];
  const iexRate = x.iex?.rate ?? null;
  const exRs = (kwhV: number) => (kwhV > 0.5 && iexRate != null ? rs(kwhV * iexRate) : null);
  const bold = (v: string) => ({ value: v, type: String, fontWeight: 'bold' as const });
  const share = (f: SettlementFigures) => n(f.demandKwh > 0 ? Math.min(f.settledKwh, f.demandKwh) / f.demandKwh : null, '0.0%');

  const slots: SheetData = [title, note, [], [H('ToD window'), H('ToD'), H('Hours'), H('UPSLDC periods'), H('IEX settled kWh'), H('Solar settled kWh'), H('Settled kWh'),
    H('Consumption kWh'), H('IEX used kWh'), H('Solar used kWh'), H('Grid kWh'), H('Excess IEX kWh'), H('Excess IEX ₹'), H('Excess solar kWh'), H('Settled share of consumption')]];
  const slotRow = (label: Row[number], name: string | null, hours: number, periodsText: string | null, r: SettlementFigures): Row => [label, t(name), n(hours, '0.00'), t(periodsText),
    kwh(r.iexKwh), kwh(r.solarKwh), kwh(r.settledKwh), kwh(r.demandKwh), kwh(r.iexUsedKwh), kwh(r.solarUsedKwh), kwh(r.gridKwh),
    kwh(r.excessIexKwh), exRs(r.excessIexKwh), kwh(r.excessSolarKwh), share(r)];
  for (const r of s.slots) slots.push(slotRow(t(SLOT_NAME[r.slot] ?? r.slot), r.name ?? null, r.hours, r.periods.map(periodLabel).join(', '), r));
  const tt = s.total;
  slots.push(slotRow(bold('Total'), null, s.slots.reduce((a, r) => a + r.hours, 0), null, tt));

  const mwh3 = (v: number) => n(v, '#,##0.000');
  const periods: SheetData = [title, note, [], [H('UPSLDC time period'), H('ToD window'), H('Runs into another window'), H('IEX (A) MWh'), H('Solar (B) MWh'), H('Total (C) MWh'),
    H('STU loss kWh'), H('Wheeling loss kWh'), H('IEX settled kWh'), H('Solar settled kWh'), H('Settled kWh'), H('Base kVAh'),
    H('Consumption kWh'), H('Settled − consumption kWh (periods in a window net; see By ToD window)')]];
  for (const p of s.periods) {
    periods.push([t(periodLabel(p.label)), t(p.tod || null), t(p.mixed ? 'yes (settles in the window it overlaps most)' : null), mwh3(p.aMwh), mwh3(p.bMwh), mwh3(p.cMwh),
      kwh(p.stuLossKwh), kwh(p.wheelingLossKwh), kwh(p.iexKwh), kwh(p.solarKwh), kwh(p.settledKwh), kwh(p.baseKvah),
      kwh(p.demandKwh), kwh(p.netKwh)]);
  }
  periods.push([bold('Total'), null, null, mwh3(tt.aMwh), mwh3(tt.bMwh), mwh3(tt.cMwh), kwh(tt.stuLossKwh), kwh(tt.wheelingLossKwh),
    kwh(tt.iexKwh), kwh(tt.solarKwh), kwh(tt.settledKwh), kwh(tt.baseKvah), kwh(tt.demandKwh), kwh(tt.settledKwh - tt.demandKwh)]);

  const days = Math.max(x.days.withData, 1);
  const blocks: SheetData = [title, [t(`Consumption summed over ${use} per 15-minute block; settled IEX and solar spread evenly over each UPSLDC period's blocks. Average kW = kWh ÷ ${days} days × 4.`)], [],
    [H('Block'), H('From'), H('To'), H('ToD'), H('Consumption kWh (month)'), H('IEX settled kWh (month)'), H('Solar settled kWh (month)'),
      H('Average consumption kW'), H('Average IEX settled kW'), H('Average solar settled kW')]];
  for (let i = 0; i < 96; i++) {
    const dem = x.demandByBlock[i] ?? 0, ix = x.settledBlocks.iex[i] ?? 0, so = x.settledBlocks.solar[i] ?? 0;
    blocks.push([n(i + 1), t(blockStart(i + 1)), t(blockEnd(i + 1)), t(x.slotByBlock[i] ?? null), kwh(dem), kwh(ix), kwh(so),
      kwh((dem / days) * 4), kwh((ix / days) * 4), kwh((so / days) * 4)]);
  }

  const hist: SheetData = [[t(`${meta.plant} (${meta.client}) · every bill with a UPSLDC energy account · generated ${meta.generatedAt} IST`)],
    [t('Excess = settled units beyond the ToD window\'s metered consumption, summed over the windows; IEX is set against consumption first. Provisional: the consumption month is still running.')], [],
    [H('Bill'), H('OA month'), H('Status'), H('Days with meter data'), H('Consumption kWh'), H('Settled kWh'), H('Grid kWh'),
      H('Excess IEX kWh'), H('Excess IEX ₹'), H('Excess solar kWh'), H('ToD windows with excess')]];
  for (const b of history) {
    hist.push([t(monthLabel(b.bill)), t(monthLabel(b.oaMonth)),
      t(!b.daysWithData ? 'No meter data' : b.partial ? `Provisional (consumption to ${b.daysTo ?? '—'})` : 'Final'), n(b.daysWithData),
      kwh(b.daysWithData ? b.consumptionKwh : null), kwh(b.settledKwh), kwh(b.daysWithData ? b.gridKwh : null),
      kwh(b.excessIexKwh), b.excessIexKwh > 0.5 ? rs(b.excessIexRs) : null, kwh(b.excessSolarKwh),
      t(b.slots.map((x) => SLOT_NAME[x] ?? x).join(', ') || null)]);
  }

  const widths = (first: number, rest: number, count: number) => [{ width: first }, ...Array.from({ length: count }, () => ({ width: rest }))];
  return writeXlsxFile([
    { sheet: 'By ToD window', data: slots, stickyRowsCount: 4, columns: [{ width: 15 }, { width: 11 }, { width: 8 }, { width: 40 }, ...Array.from({ length: 11 }, () => ({ width: 15 }))] },
    { sheet: 'By time period', data: periods, stickyRowsCount: 4, columns: [{ width: 16 }, { width: 11 }, { width: 18 }, ...Array.from({ length: 12 }, () => ({ width: 15 }))] },
    { sheet: 'Block-wise consumption', data: blocks, stickyRowsCount: 4, columns: widths(8, 16, 9) },
    { sheet: 'Bills with excess', data: hist, stickyRowsCount: 4, columns: [{ width: 16 }, { width: 16 }, { width: 30 }, ...Array.from({ length: 7 }, () => ({ width: 15 })), { width: 22 }] },
  ], { fontFamily: 'Calibri', fontSize: 11 }).toBuffer();
}

// ---------------------------------------------------------------------------- billing

export async function billingWorkbook(b: BillingData, meta: ExportMeta, discom?: DiscomBill | null): Promise<Buffer> {
  const title: Row = [t(`${meta.plant} (${meta.client}) · energy bill by month · ${meta.from} to ${meta.to} · generated ${meta.generatedAt} IST`)];
  const note: Row = [t('Calculated as ergOS bills: per metered block, grid kWh = demand − solar − banking adjusted discharge − exchange; grid × tariff × (1+FPPCA%) × (1+duty%); all solar × solar tariff; exchange × landed rate. Bill = grid + exchange + solar.')];
  const head: Row = [H('Month'), H('Days with data'), H('Demand kWh'), H('Grid kWh'), H('Grid ₹/kWh'), H('Grid cost ₹'), H('Exchange kWh'), H('Exchange ₹/kWh'),
    H('Exchange cost ₹'), H('Solar kWh'), H('Solar ₹/kWh'), H('Solar cost ₹'), H('Total bill ₹'), H('Average ₹/kWh'), H('Banking drawn kWh'),
    H('Cost saved by banking ₹'), H('Cost if all from grid ₹'), H('Bill in compared blocks ₹'), H('Net vs all grid ₹'), H('Saved on energy used ₹'), H('Paid beyond demand ₹'), H('Note')];
  const row = (label: Row[number], m: BillSummary, extra: string | null): Row => [
    label, n(m.daysWithData), kwh(m.demandKwh), kwh(m.gridKwh), rate(m.gridRate), rs(m.gridCostRs), kwh(m.exchangeKwh), rate(m.exchangeRate),
    rs(m.exchangeCostRs), kwh(m.solarKwh), rate(m.solarRate), rs(m.solarCostRs), rs(m.totalCostRs), rate(m.avgRate), kwh(m.bankKwh),
    rs(m.bankSavedRs), rs(m.allGridPricedRs), rs(m.billPricedRs), rs(m.netVsGridRs), rs(m.savedOnUsedRs), rs(m.excessPricedRs), t(extra)];
  const monthly: SheetData = [title, note, [], head];
  for (const m of b.months) {
    const notes = [m.partial ? 'month to date' : null, m.fallbackDays ? `${m.fallbackDays} days priced with the ToD-schedule fallback` : null,
      m.gridUnpricedKwh > 0.5 ? `${Math.round(m.gridUnpricedKwh)} grid kWh without a rate` : null].filter(Boolean).join('; ');
    monthly.push(row(t(m.month), m, notes || null));
  }
  monthly.push([], row({ value: 'Total', type: String, fontWeight: 'bold' }, b.total, null));

  const segs: SheetData = [title, note, [], [H('Month'), H('Segment'), H('ToD type'), H('Blocks'), H('Demand kWh'), H('Grid kWh'), H('Grid cost ₹'),
    H('Exchange kWh'), H('Exchange cost ₹'), H('Solar kWh'), H('Solar cost ₹'), H('Segment bill ₹'), H('Average ₹/kWh'), H('Banking saved ₹')]];
  for (const m of b.months) {
    for (const s of m.segments) {
      const tot = s.gridCostRs + s.exchangeCostRs + s.solarCostRs;
      segs.push([t(m.month), t(s.key), t(s.todType), t(s.blocks), kwh(s.demandKwh), kwh(s.gridKwh), rs(s.gridCostRs), kwh(s.exchangeKwh),
        rs(s.exchangeCostRs), kwh(s.solarKwh), rs(s.solarCostRs), rs(tot), rate(s.demandKwh ? tot / s.demandKwh : null), rs(s.bankSavedRs)]);
    }
  }

  const days: SheetData = [title, note, [], [H('Date'), H('Demand kWh'), H('Grid kWh'), H('Grid cost ₹'), H('Exchange kWh'), H('Exchange cost ₹'),
    H('Solar kWh'), H('Solar cost ₹'), H('Total bill ₹'), H('Average ₹/kWh'), H('Cost saved by banking ₹'), H('Cost if all from grid ₹'), H('Tariff')]];
  for (const x of [...b.days].reverse()) {
    if (!x.blocks) continue;
    days.push([d(x.date), kwh(x.bill.demandKwh), kwh(x.bill.gridKwh), rs(x.gridCostRs), kwh(x.bill.exchangeKwh), rs(x.exchangeCostRs),
      kwh(x.bill.solarKwh), rs(x.solarCostRs), rs(x.totalCostRs), rate(x.bill.demandKwh ? x.totalCostRs / x.bill.demandKwh : null),
      rs(x.bankSavedRs), rs(x.allGridCostRs), t(x.pricedBy === 'fallback' ? 'ToD schedule (fallback)' : 'ergOS tariff')]);
  }
  const bill = discom?.savings ? discomSheet(discom, meta) : null;
  const working = discom?.savings ? savingsWorkingSheet(discom, meta) : null;
  return writeXlsxFile([
    ...(working ? [{ sheet: 'Savings working', data: working, columns: [{ width: 44 }, ...Array.from({ length: 13 }, () => ({ width: 17 }))] }] : []),
    ...(bill ? [{ sheet: 'DISCOM bill', data: bill, columns: [{ width: 34 }, ...Array.from({ length: 12 }, () => ({ width: 16 }))] }] : []),
    { sheet: 'Monthly', data: monthly, stickyRowsCount: 4, columns: [{ width: 12 }, ...Array.from({ length: 20 }, () => ({ width: 15 })), { width: 34 }] },
    { sheet: 'ToD segments', data: segs, stickyRowsCount: 4, columns: [{ width: 12 }, { width: 13 }, { width: 11 }, { width: 9 }, ...Array.from({ length: 10 }, () => ({ width: 15 }))] },
    { sheet: 'Day-wise', data: days, stickyRowsCount: 4, columns: [{ width: 13 }, ...Array.from({ length: 11 }, () => ({ width: 15 })), { width: 22 }] },
  ], { fontFamily: 'Calibri', fontSize: 11 }).toBuffer();
}

/**
 * The savings working, laid out like the A65 savings working (Annexure 1) and built from live formulas: inputs
 * (the bill's figures, UPSLDC's units, the IEX cost from the obligation reports and the standard rates) feed the
 * IEX units, the solar units and charges, the settlement per ToD slot (carried-in OA, then IEX, then solar), and
 * the comparison of all from the grid ("Non OA") with grid + OA + IEX. Change an input and every total follows.
 */
function savingsWorkingSheet(x: DiscomBill, meta: ExportMeta): SheetData {
  const s = x.savings!, r = x.reading;
  const rows: SheetData = [];
  const add = (row: Row): number => { rows.push(row); return rows.length; };
  const F = (expr: string, format = '#,##0.00') => ({ type: 'Formula' as const, value: expr, format })   // no leading '=': the file stores formulas without it;
  const bold = (v: string) => ({ value: v, type: String, fontWeight: 'bold' as const });
  const pctIn = (v: number) => n(v, '0.00%');
  const col = (i: number) => String.fromCharCode(65 + i);   // 0 → A
  const use = monthLabel(r.consumption_month), oa = r.oa_month ? monthLabel(r.oa_month) : '';

  add([t(`${meta.plant} (${meta.client}) · savings working · open access month ${oa} → ${use} consumption bill (no. ${r.bill_no ?? '—'}, dated ${r.bill_date ?? '—'}) · generated ${meta.generatedAt} IST`)]);
  add([t('Blue-grey headings are inputs (from the bill, UPSLDC\'s energy account, the IEX obligation reports, and the standard rates); every other figure is a formula. Settlement per ToD slot: OA carried in on the bill first, then IEX, then solar.')]);
  add([]);

  // ------------------------------------------------------------------ inputs
  add([H('Inputs'), H('Value'), H('Source')]);
  const inp: Record<string, string> = {};
  const input = (key: string, label: string, cell: Row[number], source: string) => { inp[key] = `$B$${add([t(label), cell, t(source)])}`; };
  input('fppa', 'FPPA surcharge %', pctIn(n0(r.fppa_pct) / 100), 'bill');
  input('ed', 'Electricity duty %', pctIn(edRate(r as unknown as BillHeaderIn)), r.ed_rs === 0 ? 'bill (₹0 ED charged: exempt)' : 'bill');
  input('rebate', 'Due-date rebate %', pctIn(n0(r.rebate_pct) / 100), 'bill');
  input('stu', 'STU transmission loss', pctIn(s.stu), 'standard');
  input('ll', 'Wheeling (line) loss', pctIn(s.lineLoss), 'bill');
  input('pf', 'Power factor', n(s.pf, '0.000'), 'bill');
  input('fixed', 'Fixed charges ₹', rs(r.fixed_rs ?? 0), 'bill');
  input('min', 'Minimum charges ₹', rs(r.minimum_rs ?? 0), 'bill');
  input('xd', 'Excess demand charges ₹', rs(r.excess_demand_rs ?? 0), 'bill (not in the FPPA / ED base)');
  input('lowpf', 'Low PF surcharge ₹', rs(r.low_pf_rs ?? 0), 'bill');
  input('iex', 'Total IEX cost ₹', rs(s.iex.costRs), `IEX obligation reports, ${oa}`);
  input('css', 'CSS ₹/kWh (on IEX after losses)', n(CSS_RATE, '0.0000'), 'standard');
  input('gen', 'Solar generation price ₹/kWh', n(SOLAR_GEN_RATE, '0.0000'), 'standard');
  input('stuc', 'STU transmission charge ₹/kWh (on generation)', n(SOLAR_STU_RATE, '0.0000'), 'standard');
  input('wh', 'Wheeling charge ₹/kWh (on generation less STU loss)', n(SOLAR_WHEELING_RATE, '0.0000'), 'standard');
  input('share', 'Solar pays this share of STU and wheeling charges', pctIn(SOLAR_CHARGE_SHARE), '50% waiver for solar; IEX pays none here');
  add([]);

  const slots = s.slots, k = slots.length;
  const label = (z: (typeof slots)[number]) => t(z.hours ?? `TOD-${z.tod}`);

  // ------------------------------------------------------------------ IEX units (UPSLDC A)
  add([bold('IEX units (UPSLDC inter-state share A)')]);
  add([H('TOD'), H('Grid energy charge (₹/kVAh)'), H('IEX units before losses (kWh)'), H('Losses (kWh)'), H('IEX units after losses (kWh)'), H('IEX units after losses (kVAh)')]);
  const iexFirst = rows.length + 1;
  for (const z of slots) {
    const i = rows.length + 1;
    add([label(z), n(z.rate ?? 0, '0.00'), kwh(z.aKwh), F(`C${i}-C${i}*(1-${inp.stu})*(1-${inp.ll})`), F(`C${i}-D${i}`), F(`E${i}/${inp.pf}`)]);
  }
  const iexLast = rows.length;
  const iexTot = add([bold('Total'), null, F(`SUM(C${iexFirst}:C${iexLast})`), F(`SUM(D${iexFirst}:D${iexLast})`), F(`SUM(E${iexFirst}:E${iexLast})`), F(`SUM(F${iexFirst}:F${iexLast})`)]);
  const cssRow = add([t('CSS ₹ (IEX after losses × CSS rate)'), null, null, null, F(`E${iexTot}*${inp.css}`)]);
  add([]);

  // ------------------------------------------------------------------ solar units (UPSLDC B)
  add([bold('Solar units (UPSLDC intra-state share B = generation)')]);
  add([H('TOD'), H('Grid energy charge (₹/kVAh)'), H('Solar units before losses (kWh)'), H('Losses (kWh)'), H('Solar units after losses (kWh)'), H('Solar units after losses (kVAh)')]);
  const solFirst = rows.length + 1;
  for (const z of slots) {
    const i = rows.length + 1;
    add([label(z), n(z.rate ?? 0, '0.00'), kwh(z.bKwh), F(`C${i}-C${i}*(1-${inp.stu})*(1-${inp.ll})`), F(`C${i}-D${i}`), F(`E${i}/${inp.pf}`)]);
  }
  const solLast = rows.length;
  const solTot = add([bold('Total generation'), null, F(`SUM(C${solFirst}:C${solLast})`), F(`SUM(D${solFirst}:D${solLast})`), F(`SUM(E${solFirst}:E${solLast})`), F(`SUM(F${solFirst}:F${solLast})`)]);
  const genRow = add([t('Solar generation cost ₹ (generation × price)'), null, null, null, F(`C${solTot}*${inp.gen}`)]);
  const stuRow = add([t('STU transmission charges ₹ (generation × charge × share)'), null, null, null, F(`C${solTot}*${inp.stuc}*${inp.share}`)]);
  const whRow = add([t('Wheeling charges ₹ (generation × (1 − STU loss) × charge × share)'), null, null, null, F(`C${solTot}*(1-${inp.stu})*${inp.wh}*${inp.share}`)]);
  add([]);

  // ------------------------------------------------------------------ settlement per ToD slot
  add([bold('Settlement per ToD slot: OA carried in first, then IEX, then solar; the rest from the grid')]);
  add([H('TOD'), H('Grid energy charge (₹/kVAh)'), H('Consumption (kVAh, bill)'), H('OA carried in (kVAh, bill)'), H('IEX after losses (kVAh)'),
    H('Solar after losses (kVAh)'), H('Carried in used (kVAh)'), H('IEX used (kVAh)'), H('Solar used (kVAh)'), H('Grid units (kVAh)'),
    H('Billable units (kVAh, bill)'), H('Grid − billable (kVAh)'), H('Excess IEX (kVAh)'), H('Excess solar (kVAh)')]);
  const setFirst = rows.length + 1;
  slots.forEach((z, j) => {
    const i = rows.length + 1;
    add([label(z), n(z.rate ?? 0, '0.00'), kwh(z.consumptionKvah), kwh(z.carriedKvah), F(`F${iexFirst + j}`), F(`F${solFirst + j}`),
      F(`MIN(D${i},C${i})`), F(`MIN(E${i},C${i}-G${i})`), F(`MIN(F${i},C${i}-G${i}-H${i})`), F(`C${i}-G${i}-H${i}-I${i}`),
      kwh(z.billGridKvah), F(`J${i}-K${i}`), F(`E${i}-H${i}`), F(`F${i}-I${i}`)]);
  });
  const setLast = rows.length;
  add([bold('Total'), null, ...Array.from({ length: 12 }, (_, c) => F(`SUM(${col(c + 2)}${setFirst}:${col(c + 2)}${setLast})`))]);
  add([]);

  // ------------------------------------------------------------------ savings calculation
  add([bold('Savings calculation')]);
  add([H('Particular'), H('Non OA (all from the grid) ₹'), H('Grid + OA + IEX ₹'), H('Formula')]);
  const line = (labelText: string, a: Row[number], b: Row[number], how: string) => add([t(labelText), a, b, t(how)]);
  const units = line('Units (kVAh)', F(`SUM(C${setFirst}:C${setLast})`), F(`SUM(K${setFirst}:K${setLast})`), 'consumption; billable units (bill)');
  const energy = line('Energy cost', F(`SUMPRODUCT(B${setFirst}:B${setLast},C${setFirst}:C${setLast})`),
    F(`SUMPRODUCT(B${setFirst}:B${setLast},K${setFirst}:K${setLast})`), 'Σ units × energy charge per ToD slot');
  const fixed = line('Fixed charges', F(inp.fixed!), F(inp.fixed!), 'bill');
  const min = line('Minimum charges', F(inp.min!), F(inp.min!), 'bill');
  const xd = line('Excess demand charges', F(inp.xd!), F(inp.xd!), 'bill');
  const lowpf = line('Low PF surcharge', F(inp.lowpf!), F(inp.lowpf!), 'bill');
  const fppa = line('FPPA', F(`(B${energy}+B${fixed}+B${min})*${inp.fppa}`), F(`(C${energy}+C${fixed}+C${min})*${inp.fppa}`), '(energy + fixed + minimum) × FPPA %');
  const ed = line('Electricity duty', F(`(B${energy}+B${fixed}+B${min}+B${fppa})*${inp.ed}`), F(`(C${energy}+C${fixed}+C${min}+C${fppa})*${inp.ed}`), '(energy + fixed + minimum + FPPA) × ED %');
  const discom = line('DISCOM bill', F(`SUM(B${energy}:B${ed})`), F(`SUM(C${energy}:C${ed})`), 'energy + fixed + minimum + excess demand + low PF + FPPA + ED');
  const iex = line('IEX', null, F(inp.iex!), 'obligation reports');
  const css = line('CSS', null, F(`E${cssRow}`), 'IEX after losses × CSS rate');
  const gen = line('Solar generation', null, F(`E${genRow}`), 'generation × price');
  const stuc = line('STU transmission charges (solar)', null, F(`E${stuRow}`), 'generation × charge × 50%');
  const wh = line('Wheeling charges (solar)', null, F(`E${whRow}`), 'generation × (1 − STU loss) × charge × 50%');
  const total = line('Total cost', F(`B${discom}`), F(`C${discom}+SUM(C${iex}:C${wh})`), 'DISCOM bill + IEX + CSS + solar');
  line('Per unit cost (₹/kVAh)', F(`B${total}/B${units}`, '0.0000'), F(`C${total}/B${units}`, '0.0000'), 'total ÷ consumption');
  const sav = add([bold('Savings'), null, F(`B${total}-C${total}`), t('Non OA − (Grid + OA + IEX)')]);
  add([t('Savings per unit (₹/kVAh)'), null, F(`C${sav}/B${units}`, '0.0000'), t('savings ÷ consumption')]);
  const reb = line('Due-date rebate', F(`(B${energy}+B${fixed}+B${min}+B${fppa})*${inp.rebate}`), F(`(C${energy}+C${fixed}+C${min}+C${fppa})*${inp.rebate}`), '(energy + fixed + minimum + FPPA) × rebate %');
  add([t('Savings after the due-date rebate'), null, F(`(B${total}-B${reb})-(C${total}-C${reb})`), t('both sides less their rebate')]);
  add([]);
  add([t('DISCOM bill as printed (energy … ED, without arrears and late payment), for checking the formula above'), null, rs(s.actual.totalRs)]);
  return rows;
}

/** The DISCOM bill sheet: realised savings from the bill read by sync/bill_reader.py (lib/bill-savings.ts). */
function discomSheet(x: DiscomBill, meta: ExportMeta): SheetData {
  const s = x.savings!, r = x.reading;
  const bold = (v: string) => ({ value: v, type: String, fontWeight: 'bold' as const });
  const yes = (ok: boolean) => t(ok ? 'yes' : 'NO');
  const use = monthLabel(r.consumption_month), oa = r.oa_month ? monthLabel(r.oa_month) : '';
  const out: SheetData = [
    [t(`${meta.plant} (${meta.client}) · DISCOM bill for ${use} consumption (open access bought in ${oa}) · bill no. ${r.bill_no ?? '—'}, dated ${r.bill_date ?? '—'} · generated ${meta.generatedAt} IST`)],
    [t(`Read from the bill by Claude (${r.model ?? '—'}); status: ${r.status}${r.checks.some((c) => !c.ok) ? ` (failed checks: ${r.checks.filter((c) => !c.ok).map((c) => c.name).join(', ')})` : ''}. `
      + `IEX and solar reaching the plant = UPSLDC A (B) × (1 − ${(s.stu * 100).toFixed(2)}% STU) × (1 − ${(s.lineLoss * 100).toFixed(2)}% line loss) ÷ PF ${s.pf}; `
      + 'each slot\'s consumption is met by OA carried in, then IEX, then solar; the rest is billed from the grid. '
      + 'All from the grid = the bill with every slot\'s whole consumption at its rate, FPPA, ED and rebate by the bill\'s formulas. Arrears and late payment surcharge are left out.')],
    [],
    [H('ToD slot'), H('UPSLDC periods'), H('Consumption kVAh'), H('OA at periphery kWh (bill)'), H('OA at periphery kWh (UPSLDC)'), H('Agrees'),
      H('IEX kVAh'), H('Solar kVAh'), H('Carried in kVAh'), H('Excess kVAh'), H('Grid kVAh (ours)'), H('Grid kVAh (bill)'), H('Agrees'),
      H('Rate ₹/kVAh'), H('Grid ₹'), H('Savings ₹')],
  ];
  for (const z of s.slots) {
    out.push([t(z.label), t(z.periods.join(', ')), kwh(z.consumptionKvah), kwh(z.billPeripheryKwh), kwh(z.upsldcPeripheryKwh), yes(z.peripheryOk),
      kwh(z.iexKvah), kwh(z.solarKvah), kwh(z.carriedKvah), kwh(z.excessIexKvah + z.excessSolarKvah), kwh(z.gridKvah), kwh(z.billGridKvah), yes(z.gridOk),
      rate(z.rate), rs(z.gridRs), rs(z.savingsRs)]);
  }
  out.push([], [H('UPSLDC period'), H('ToD slot'), H('IEX bought kWh'), H('After CTU loss kWh'), H('UPSLDC A kWh'), H('Difference kWh'), H('Agrees')]);
  for (const p of s.periods) {
    out.push([t(p.label), t(p.tod != null ? `TOD-${p.tod}` : null), kwh(p.tradeKwh), kwh(p.tradeAfterCtuKwh), kwh(p.upsldcIexKwh), kwh(p.diffKwh), yes(p.ok)]);
  }
  out.push([], [H('Cost'), H('Actual ₹'), H('All from the grid ₹'), H('Difference ₹')]);
  const line = (label: string, a: number, g: number | null, strong = false) =>
    out.push([strong ? bold(label) : t(label), rs(a), g == null ? null : rs(g), g == null ? rs(-a) : rs(g - a)]);
  line('Energy charges', s.actual.energyRs, s.allGrid.energyRs);
  line('Fixed charges', s.actual.fixedRs, s.allGrid.fixedRs);
  line('Minimum and excess demand', s.actual.minimumRs + s.actual.excessDemandRs, s.allGrid.minimumRs + s.allGrid.excessDemandRs);
  line('Low power factor surcharge', s.actual.lowPfRs, s.allGrid.lowPfRs);
  line(`FPPA (${r.fppa_pct ?? 0}%)`, s.actual.fppaRs, s.allGrid.fppaRs);
  line(`Electricity duty (${r.ed_pct ?? 0}%)`, s.actual.edRs, s.allGrid.edRs);
  line('DISCOM bill', s.actual.totalRs, s.allGrid.totalRs, true);
  line('Power exchange (obligation reports + CSS)', s.iex.totalRs, null);
  line(`Solar generation (${Math.round(s.solar.generationKwh).toLocaleString('en-IN')} kWh × ₹3.39)`, s.solar.generationRs, null);
  line('Solar STU transmission (₹0.3075/kWh on generation, 50% waived)', s.solar.stuRs, null);
  line(`Solar wheeling (₹0.9318/kWh on generation less ${(s.stu * 100).toFixed(2)}% STU loss, 50% waived)`, s.solar.wheelingRs, null);
  line('Total: realised savings', s.actualTotalRs, s.allGrid.totalRs, true);
  line(`After the ${r.rebate_pct ?? 0}% due-date rebate`, s.actualTotalAfterRebateRs, s.allGrid.totalAfterRebateRs);
  if (s.dayMismatches.length) {
    out.push([], [H('Day'), H('Trades kWh'), H('Obligation report kWh'), H('Note')]);
    for (const d0 of s.dayMismatches) out.push([d(d0.date), kwh(d0.tradeKwh), kwh(d0.reportKwh), t(d0.reportKwh == null ? 'no obligation report' : 'differs')]);
  }
  return out;
}

// ---------------------------------------------------------------------------- IEX prices
export async function iexWorkbook(x: IexData, generatedAt: string): Promise<Buffer> {
  const title: Row = [t(`IEX market clearing prices · ${x.date} · generated ${generatedAt} IST · ergOS client view`)];
  const blocks: SheetData = [title, [], [H('Date'), H('Block'), H('From'), H('To'),
    ...x.markets.map((m) => H(`${m.key} ₹/kWh`)), ...x.markets.map((m) => H(`${m.key} cleared MW`))]];
  for (let i = 0; i < 96; i++) {
    blocks.push([d(x.date), n(i + 1), t(blockStart(i + 1)), t(blockEnd(i + 1)),
      ...x.markets.map((m) => rate(m.mcp[i])), ...x.markets.map((m) => n(m.mcv[i], '#,##0.00'))]);
  }
  blocks.push([], [{ value: 'Volume-weighted average', type: String, fontWeight: 'bold' }, null, null, null, ...x.markets.map((m) => rate(m.avg))]);
  const trend: SheetData = [title, [], [H('Date'), ...x.markets.map((m) => H(`${m.key} avg ₹/kWh`)), ...x.markets.map((m) => H(`${m.key} cleared MWh`))]];
  for (const day of x.trend) {
    trend.push([d(day.date), ...x.markets.map((m) => rate(day.avg[m.key])), ...x.markets.map((m) => kwh(day.mwh[m.key]))]);
  }
  return writeXlsxFile([
    { sheet: 'Block-wise', data: blocks, stickyRowsCount: 3, columns: [{ width: 13 }, { width: 8 }, { width: 8 }, { width: 8 }, ...Array.from({ length: 6 }, () => ({ width: 15 }))] },
    { sheet: 'Last 30 days', data: trend, stickyRowsCount: 3, columns: [{ width: 13 }, ...Array.from({ length: 6 }, () => ({ width: 16 }))] },
  ], { fontFamily: 'Calibri', fontSize: 11 }).toBuffer();
}

/** A range of IEX prices: every block (one row per day and block, markets side by side) and the daily averages. */
export async function iexRangeWorkbook(x: IexRangeData, rows: IexRow[], generatedAt: string): Promise<Buffer> {
  const keys = x.markets.map((m) => m.key);
  const title: Row = [t(`IEX market clearing prices · ${x.from} to ${x.to} · generated ${generatedAt} IST · ergOS client view`)];
  const blocks: SheetData = [title, [], [H('Date'), H('Block'), H('From'), H('To'),
    ...keys.map((k) => H(`${k} ₹/kWh`)), ...keys.map((k) => H(`${k} cleared MW`))]];
  for (const r of rows) {
    blocks.push([d(r.date), n(r.block), t(blockStart(r.block)), t(blockEnd(r.block)),
      ...keys.map((k) => rate(r.mcp[k])), ...keys.map((k) => n(r.mcv[k], '#,##0.00'))]);
  }
  blocks.push([], [{ value: 'Volume-weighted average', type: String, fontWeight: 'bold' }, null, null, null, ...x.markets.map((m) => rate(m.avg))]);
  const daily: SheetData = [title, [], [H('Date'), ...keys.map((k) => H(`${k} avg ₹/kWh`)), ...keys.map((k) => H(`${k} cleared MWh`))]];
  for (const day of x.trend) daily.push([d(day.date), ...keys.map((k) => rate(day.avg[k])), ...keys.map((k) => kwh(day.mwh[k]))]);
  return writeXlsxFile([
    { sheet: 'Block-wise', data: blocks, stickyRowsCount: 3, columns: [{ width: 13 }, { width: 8 }, { width: 8 }, { width: 8 }, ...Array.from({ length: 6 }, () => ({ width: 15 }))] },
    { sheet: 'Daily averages', data: daily, stickyRowsCount: 3, columns: [{ width: 13 }, ...Array.from({ length: 6 }, () => ({ width: 16 }))] },
  ], { fontFamily: 'Calibri', fontSize: 11 }).toBuffer();
}

// ---------------------------------------------------------------------------- plant load: monthly report
// Same layout as the Haldiram monthly min / max load workbook: a summary matrix (max, min, consumption by plant
// and month), a detailed row per plant and month, and connected load vs recorded peak.

export interface LoadReportPlant { plant_id: number; name: string; connected_load: number | null }

const MON_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MON_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monShort = (m: string) => `${MON_SHORT[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const monLong = (m: string) => `${MON_LONG[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const mw = (v: number | null) => (v == null ? '—' : `${Number.isInteger(v) ? v.toFixed(1) : v} MW`);

const FONT = 'Segoe UI';
const BORDER = { borderStyle: 'thin' as const, borderColor: '#BFBFBF' };
const L = {
  title: (v: string, span: number) => ({ value: v, type: String, columnSpan: span, fontFamily: FONT, fontSize: 14, fontWeight: 'bold' as const,
    textColor: '#FFFFFF', backgroundColor: '#1F4E79', align: 'center' as const, alignVertical: 'center' as const, height: 28 }),
  subtitle: (v: string, span: number) => ({ value: v, type: String, columnSpan: span, fontFamily: FONT, fontSize: 10,
    textColor: '#E0F1E5', backgroundColor: '#2F5597', align: 'center' as const, alignVertical: 'center' as const, height: 20 }),
  section: (v: string) => ({ value: v, type: String, fontFamily: FONT, fontSize: 11, fontWeight: 'bold' as const, textColor: '#1F4E79' }),
  head: (v: string, bg = '#2F5597') => ({ value: v, type: String, fontFamily: FONT, fontSize: 10, fontWeight: 'bold' as const, textColor: '#FFFFFF',
    backgroundColor: bg, align: 'center' as const, alignVertical: 'center' as const, wrap: true, height: 24, ...BORDER }),
  num: (v: number, o: { bg?: string; bold?: boolean } = {}) => ({ value: Math.round(v * 100) / 100, type: Number, format: '#,##0.00', fontFamily: FONT, fontSize: 10,
    align: 'right' as const, ...(o.bg ? { backgroundColor: o.bg } : {}), ...(o.bold ? { fontWeight: 'bold' as const } : {}), ...BORDER }),
  text: (v: string, o: { center?: boolean; bold?: boolean } = {}) => ({ value: v, type: String, fontFamily: FONT, fontSize: 10,
    ...(o.center ? { align: 'center' as const } : {}), ...(o.bold ? { fontWeight: 'bold' as const } : {}), ...BORDER }),
  int: (v: number) => ({ value: v, type: Number, fontFamily: FONT, fontSize: 10, align: 'center' as const, ...BORDER }),
  none: () => ({ value: '—', type: String, fontFamily: FONT, fontSize: 9, textColor: '#666666', align: 'center' as const, ...BORDER }),
};

export async function plantLoadWorkbook(x: {
  client: string; plants: LoadReportPlant[]; months: string[]; rows: PlantMonthLoad[]; generatedAt: string;
}): Promise<Buffer> {
  const at = new Map(x.rows.map((r) => [`${r.plant_id}|${r.month}`, r]));
  const get = (p: LoadReportPlant, m: string) => at.get(`${p.plant_id}|${m}`);
  const who = x.client.toUpperCase();
  const period = x.months.length ? `${monLong(x.months[0]!)} to ${monLong(x.months[x.months.length - 1]!)}` : '';
  const W = x.months.length + 3;

  // ---- sheet 1: monthly summary matrix
  const matrix: SheetData = [
    [L.title(`${who} PLANTS — MONTHLY DEMAND & LOAD REPORT`, W)],
    [L.subtitle(`Period: ${period} | Unit: Kilowatts (kW) based on 15-minute billing blocks (kwh_delta * 4.0) | Generated ${x.generatedAt} IST`, W)],
    [],
  ];
  const table = (title: string, bg: string, cellBg: string | undefined, last: string,
    value: (r: PlantMonthLoad) => number, period: (vals: number[]) => number) => {
    matrix.push([L.section(title)]);
    matrix.push([L.head('Plant Name', bg), L.head('Connected Load', bg), ...x.months.map((m) => L.head(monShort(m), bg)), L.head(last, bg)]);
    for (const p of x.plants) {
      const vals = x.months.map((m) => get(p, m)).map((r) => (r ? value(r) : null));
      const have = vals.filter((v): v is number => v != null);
      matrix.push([L.text(p.name, { bold: true }), L.text(mw(p.connected_load), { center: true }),
        ...vals.map((v) => (v == null ? L.none() : L.num(v, { bg: cellBg }))),
        have.length ? L.num(period(have), { bold: true }) : L.none()]);
    }
    matrix.push([], []);
  };
  table('TABLE 1: MAXIMUM LOAD / PEAK DEMAND (kW)', '#2F5597', '#FCE4D6', 'Period Peak', (r) => r.max_kw, (v) => Math.max(...v));
  table('TABLE 2: MINIMUM LOAD / BASE DEMAND (kW)', '#418F59', '#DDEBF7', 'Period Min', (r) => r.min_kw, (v) => Math.min(...v));
  table('TABLE 3: TOTAL CONSUMPTION (MWh)', '#7030A0', undefined, 'Period Total', (r) => r.kwh / 1000, (v) => v.reduce((a, b) => a + b, 0));

  // ---- sheet 2: one row per plant and month
  const H2 = ['Plant ID', 'Plant Name', 'Connected Load (MW)', 'Month', 'Status', 'Max Load (kW)', 'Max Date', 'Max Time', 'Max Block',
    'Min Load (kW)', 'Min Date', 'Min Time', 'Min Non-Zero (kW)', 'Average Load (kW)', 'Total Energy (MWh)'];
  const detail: SheetData = [[L.title(`${who} PLANTS — MONTHLY DEMAND DETAILED AUDIT TABLE`, H2.length)], [], H2.map((h) => L.head(h))];
  for (const p of x.plants) {
    for (const m of x.months) {
      const r = get(p, m);
      const lead = [L.int(p.plant_id), L.text(p.name), p.connected_load != null ? L.num(p.connected_load) : L.none(), L.text(monLong(m)),
        L.text(r ? 'Active' : 'No readings', { center: true })];
      detail.push(r ? [...lead,
        L.num(r.max_kw), L.text(r.max_date, { center: true }), L.text(blockStart(r.max_block), { center: true }), L.int(r.max_block),
        L.num(r.min_kw), L.text(r.min_date, { center: true }), L.text(blockStart(r.min_block), { center: true }),
        r.min_nonzero_kw != null ? L.num(r.min_nonzero_kw) : L.none(), L.num(r.avg_kw), L.num(r.kwh / 1000)]
        : [...lead, ...Array.from({ length: 10 }, () => L.none())]);
    }
  }

  // ---- sheet 3: connected load vs the period's recorded peak
  const H3 = ['Plant ID', 'Plant Name', 'Connected Load (MW)', 'Connected Load (kW)', 'Recorded Peak (kW)', 'Peak Month & Date', 'Peak % of Connected Load'];
  const capacity: SheetData = [[L.title(`${who} PLANTS — CONTRACT CAPACITY VS PEAK RECORDED DEMAND`, H3.length)], [], H3.map((h) => L.head(h))];
  for (const p of x.plants) {
    const peak = x.months.map((m) => get(p, m)).filter((r): r is PlantMonthLoad => !!r)
      .reduce<PlantMonthLoad | null>((a, r) => (!a || r.max_kw > a.max_kw ? r : a), null);
    const kw = p.connected_load != null ? p.connected_load * 1000 : null;
    const share = peak && kw ? peak.max_kw / kw : null;
    const over = share != null && share > 1;
    capacity.push([L.int(p.plant_id), L.text(p.name), p.connected_load != null ? L.num(p.connected_load) : L.none(), kw != null ? L.num(kw) : L.none(),
      peak ? L.num(peak.max_kw) : L.none(),
      peak ? L.text(`${monLong(peak.month)} (${peak.max_date} ${blockStart(peak.max_block)})`) : L.none(),
      share != null ? { value: share, type: Number, format: '0.0%', fontFamily: FONT, fontSize: 10, align: 'center' as const, ...BORDER,
        ...(over ? { backgroundColor: '#FFC7CE', textColor: '#9C0006', fontWeight: 'bold' as const } : {}) } : L.none()]);
  }

  return writeXlsxFile([
    { sheet: 'Monthly Summary Matrix', data: matrix, columns: [{ width: 44 }, { width: 18 }, ...x.months.map(() => ({ width: 12 })), { width: 16 }] },
    { sheet: 'Detailed Interval Records', data: detail,
      columns: [12, 17, 23, 18, 20, 17, 14, 12, 13, 17, 14, 12, 21, 21, 22].map((width) => ({ width })) },
    { sheet: 'Capacity & Peak Analysis', data: capacity, columns: [12, 17, 23, 23, 22, 37, 28].map((width) => ({ width })) },
  ], { fontFamily: FONT, fontSize: 10 }).toBuffer();
}

// ---------------------------------------------------------------------------- annual summary

/**
 * Reports › Annual summary: one row per consumption month of the financial year, with the year's totals.
 * The same figures as the page (lib/annual.ts).
 */
export async function annualWorkbook(s: AnnualSummary, meta: { plant: string; client: string; generatedAt: string; savings: boolean }): Promise<Buffer> {
  const title: Row = [t(`${meta.plant} (${meta.client}) · annual electricity summary · ${fyLabel(s.fy)} (${fyRange(s.fy)}) · generated ${meta.generatedAt} IST`)];
  const note: Row = [t(`Each read bill sits in the month its power was consumed; totals cover the ${s.bills.length} read bills only. DISCOM bill = energy + fixed + minimum + excess demand + low PF + FPPA + ED as printed; arrears and late payment left out.${meta.savings ? ' All-grid cost: the same consumption at the DISCOM’s ToD rates with its fixed charges, FPPA and duty. Saved = all-grid − DISCOM bill − IEX − solar, before the due-date rebate.' : ''}`)];
  const pct = (v: number | null | undefined) => n(v, '0.0%');
  const head: Row = [H('Month'), H('Bill'), H('Consumption kVAh'), H('From grid kVAh'), H('FPPA %'), H('Energy ₹'), H('Fixed ₹'), H('Minimum ₹'),
    H('Excess demand + low PF ₹'), H('FPPA ₹'), H('ED ₹'), H('DISCOM bill ₹'), H('Rebate ₹'), H('IEX kWh'), H('IEX ₹'), H('Solar kWh'), H('Solar ₹'),
    ...(meta.savings ? [H('All-grid cost ₹'), H('Saved ₹'), H('Saved %')] : [])];
  const monthly: SheetData = [title, note, [], head];
  for (const m of s.months) {
    const b = m.bill;
    if (!b) {
      monthly.push([t(monthLabel(m.month)), t(m.state === 'missing' ? 'No bill' : m.state === 'due' ? `Bill due ${monthLabel(m.dueIn)}` : 'Not yet')]);
      continue;
    }
    if (b.incomplete) {
      monthly.push([t(monthLabel(b.month)), t('Energy charge not read: left out of the totals')]);
      continue;
    }
    const c = b.charges;
    const status = [b.kind === 'other' ? 'Not an OA adjustment bill' : null, b.status === 'needs_review' ? 'Needs review' : null,
      b.noUpsldc ? 'No UPSLDC account: IEX and solar not priced' : null].filter(Boolean).join('; ') || 'Read';
    monthly.push([t(monthLabel(b.month)), t(status), kwh(b.consumptionKvah), kwh(b.gridKvah), n(b.fppaPct, '0.00'), rs(c.energyRs), rs(c.fixedRs), rs(c.minimumRs),
      rs(c.excessDemandRs + c.lowPfRs), rs(c.fppaRs), rs(c.edRs), rs(c.totalRs), rs(c.rebateRs), kwh(b.iex?.kwh), rs(b.iex?.rs), kwh(b.solar?.kwh), rs(b.solar?.rs),
      ...(meta.savings ? [rs(b.allGridRs), rs(b.savingsRs), pct(b.savingsRs != null && b.allGridRs ? b.savingsRs / b.allGridRs : null)] : [])]);
  }
  const c = s.charges, sv = s.savings;
  const bold = (v: string) => ({ value: v, type: String, fontWeight: 'bold' as const });
  monthly.push([], [bold('Total'), t(`${s.bills.length} bills`), kwh(s.consumptionKvah), kwh(s.gridKvah), null, rs(c.energyRs), rs(c.fixedRs), rs(c.minimumRs),
    rs(c.excessDemandRs + c.lowPfRs), rs(c.fppaRs), rs(c.edRs), rs(c.totalRs), rs(c.rebateRs), kwh(s.iex.kwh), rs(s.iex.rs), kwh(s.solar.kwh), rs(s.solar.rs),
    ...(meta.savings ? [rs(sv?.allGridRs), rs(sv?.savingsRs), pct(sv?.pct)] : [])]);
  return writeXlsxFile([
    { sheet: 'Monthly', data: monthly, stickyRowsCount: 4, columns: [{ width: 16 }, { width: 24 }, ...Array.from({ length: 19 }, () => ({ width: 15 }))] },
  ], { fontFamily: 'Calibri', fontSize: 11 }).toBuffer();
}
