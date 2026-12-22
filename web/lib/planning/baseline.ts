// Each plant's own level: its Normal month, the days its meter can be trusted, the weekday and 15-minute pattern, OA solar
// and bill terms. Pure.
import { AVG_MONTH_DAYS, monthName, shiftMonth, weekday } from './calendar.ts';
import { groupBy, mean, median, quantile, rollingMedian, sum } from './stats.ts';
import type { BillHeader, BillTerms, BillTod, DayLoad, Landed, MeterDay, MonthlyHistory, Plant, PlantInputs } from './types.ts';

const SOLAR_DAYS = 28;
const total = (a: readonly (number | null)[]) => sum(a.map((x) => x ?? 0));
const count = (a: readonly (number | null)[]) => a.reduce<number>((n, x) => n + (x == null ? 0 : 1), 0);

/** Billed grid kWh per month: at least three ToD lines, kVAh × power factor. */
export function billedMonths(tod: readonly BillTod[], headers: readonly BillHeader[]): { month: string; kwh: number }[] {
  const pf = new Map(headers.map((h) => [h.month, h.pf]));
  return [...groupBy(tod, (t) => t.month)].sort(([a], [b]) => (a < b ? -1 : 1)).flatMap(([month, rows]) => {
    const kvah = total(rows.map((r) => r.kvah));
    return rows.length >= 3 && kvah > 0 ? [{ month, kwh: kvah * (pf.get(month) ?? 1) }] : [];
  });
}

/** Daily load, and whether the meter can be believed that day: no gaps, no outliers, no under-read against the bill. */
export function dailyLoad(days: readonly MeterDay[], bills: readonly { month: string; kwh: number }[]): DayLoad[] {
  const d = days.map((x) => ({ date: x.date, month: x.date.slice(0, 7), kwh: total(x.demand), gap: count(x.demand) < 96 }));
  const kwh = d.map((x) => x.kwh);
  // outliers against the plant's own level at the time: a meter can change scale
  const roll29 = rollingMedian(d.map((x) => (!x.gap && x.kwh > 0 ? x.kwh : NaN)), 29, 5);
  const med = median(d.filter((x) => !x.gap && x.kwh > 0).slice(-120).map((x) => x.kwh));
  const metered = new Map([...groupBy(d, (x) => x.month)].map(([m, r]) => [m, sum(r.map((x) => x.kwh))]));
  const billed = new Map(bills.map((b) => [b.month, b.kwh]));
  const ratio = d.map((x) => (billed.has(x.month) ? metered.get(x.month)! / billed.get(x.month)! : NaN));
  const level = ratio.some((r) => r >= 0.8) ? median(d.filter((x, i) => ratio[i]! >= 0.8 && !x.gap).map((x) => x.kwh)) : med;
  const roll7 = rollingMedian(kwh, 7, 4);
  const usable = d.map((x, i) => {
    const usual = Number.isNaN(roll29[i]!) ? med : roll29[i]!;
    const outlier = x.kwh > 3 * usual || x.kwh <= 0;
    const suspect = Number.isNaN(ratio[i]!) && roll7[i]! < 0.6 * level;      // no bill yet, and well below the billed level
    return !(x.gap || outlier || ratio[i]! < 0.8 || suspect);
  });
  // an off day: well below the plant's own usual level
  const usualLevel = rollingMedian(kwh.map((k, i) => (usable[i] ? k : NaN)), 29, 7);
  return d.map((x, i) => ({ date: x.date, month: x.month, kwh: x.kwh, usable: usable[i]!, off: usable[i]! && x.kwh < 0.6 * usualLevel[i]! }));
}

/** How a day splits across its 96 blocks: the median share of each block over `dates`. */
export function dayShape(days: readonly MeterDay[], dates: readonly string[]): number[] {
  const want = new Set(dates);
  const shares = days.filter((d) => want.has(d.date) && d.demand.length === 96).map((d) => {
    const v = d.demand.map((x) => x ?? 0);
    if (v[95]! < 0.3 * v[94]!) v[95] = v[94]!;       // the meter often drops most of the 23:45 block: a missing reading
    const t = sum(v);
    return v.map((x) => x / t);
  });
  if (!shares.length) return new Array<number>(96).fill(1 / 96);
  const m = Array.from({ length: 96 }, (_, b) => median(shares.map((s) => s[b]!)));
  const t = sum(m);
  return m.map((x) => x / t);
}

function solarShape(days: readonly MeterDay[]): { p50: number[]; p90: number[]; note: string } {
  const zero = () => new Array<number>(96).fill(0);
  if (!days.some((d) => d.solar)) return { p50: zero(), p90: zero(), note: 'no OA solar' };
  const w = days.filter((d) => d.solar && total(d.solar) > 0).slice(-SOLAR_DAYS);      // a day with no reading is missing data, not no sun
  if (!w.length) return { p50: zero(), p90: zero(), note: 'OA solar mapped but no readings' };
  const at = (b: number) => w.map((d) => d.solar![b] ?? 0);
  return {
    p50: Array.from({ length: 96 }, (_, b) => median(at(b))), p90: Array.from({ length: 96 }, (_, b) => quantile(at(b), 0.9)),
    note: `last ${w.length} days with readings, ${w[0]!.date} to ${w.at(-1)!.date}`,
  };
}

/**
 * The Normal month (kWh) and each calendar month against the year's average. Normal: an uploaded history in MWh or kWh (its
 * last 12 months), else the last 12 bills (at least 6), else the meter's trusted days. Pattern: the upload in any unit, else
 * the same source as Normal.
 */
export function normalMonth(daily: readonly DayLoad[], bills: readonly { month: string; kwh: number }[], history: MonthlyHistory | null):
{ kwh: number; source: string; hints: Record<number, number>; hintSource: string; from: 'upload' | 'bills' | 'meter' } {
  let hints: Record<number, number> | null = null, hintSource = '';
  if (history?.rows.length) {
    const r = [...groupBy(history.rows, (x) => x.month)].map(([month, x]) => ({ month, value: sum(x.map((v) => v.value)) })).sort((a, b) => (a.month < b.month ? -1 : 1));
    const by = [...groupBy(r, (x) => Number(x.month.slice(5, 7)))].map(([m, x]) => [m, mean(x.map((v) => v.value))] as const);
    const avg = mean(by.map(([, v]) => v));
    hints = Object.fromEntries(by.map(([m, v]) => [m, v / avg]));
    hintSource = `uploaded ${history.filename} (${r.length} months, ${history.unit})`;
    if (history.unit !== 't') {
      const last = r.slice(-12);
      return { kwh: mean(last.map((x) => x.value)) * (history.unit === 'MWh' ? 1000 : 1), hints, hintSource, from: 'upload',
        source: `uploaded history, average of ${last.length} months (${last[0]!.month} to ${last.at(-1)!.month})` };
    }
  }
  const b = bills.slice(-12);
  if (b.length >= 6) {
    const kwh = mean(b.map((x) => x.kwh));
    const own = Object.fromEntries(b.map((x) => [Number(x.month.slice(5, 7)), x.kwh / kwh]));
    return { kwh, hints: hints ?? own, hintSource: hintSource || 'bills', from: 'bills', source: `average of ${b.length} DISCOM bills (${b[0]!.month} to ${b.at(-1)!.month})` };
  }
  const u = daily.filter((d) => d.usable).slice(-365);
  const kwh = u.length ? mean(u.map((d) => d.kwh)) * AVG_MONTH_DAYS : NaN;
  const own = Object.fromEntries([...groupBy(u, (d) => Number(d.month.slice(5, 7)))].map(([m, x]) => [m, (mean(x.map((d) => d.kwh)) * AVG_MONTH_DAYS) / kwh]));
  return { kwh, hints: hints ?? own, hintSource: hintSource || 'meter', from: 'meter', source: `meter, ${u.length} trusted days (less than a year)` };
}

function billTerms(headers: readonly BillHeader[]): BillTerms {
  const h = [...headers].sort((a, b) => (a.month < b.month ? -1 : 1)).at(-1);
  return { month: h?.month ?? null, pf: h?.pf ?? 1, fppaPct: h?.fppaPct ?? 0, edPct: h?.edPct ?? 7.5, rebatePct: h?.rebatePct ?? 0, billableKva: h?.billableKva ?? null };
}

const n0 = (x: number) => Math.round(x).toLocaleString('en-IN');

export function buildPlant(x: PlantInputs, landed: Landed): Plant {
  const read = billedMonths(x.billTod, x.bills);
  const daily = dailyLoad(x.days, read);          // meter trust is judged on the bills Ergos has read
  // months with no bill in Ergos: the plant's own sheet, within the last year of bills
  let bills = read, filled: string[] = [];
  if (read.length && x.gridSheet.length) {
    const pf = median(x.bills.map((b) => b.pf ?? NaN)), since = shiftMonth(read.at(-1)!.month, -11), have = new Set(read.map((b) => b.month));
    const add = x.gridSheet.filter((g) => !have.has(g.month) && g.month >= since).sort((a, b) => (a.month < b.month ? -1 : 1));
    filled = add.map((g) => g.month);
    bills = [...read, ...add.map((g) => ({ month: g.month, kwh: g.kvah * pf }))].sort((a, b) => (a.month < b.month ? -1 : 1));
  }
  const normal = normalMonth(daily, bills, x.history);
  const work = daily.filter((d) => d.usable && !d.off), off = daily.filter((d) => d.usable && d.off);
  const typical = median(work.slice(-60).map((d) => d.kwh));
  const wd = groupBy(work.slice(-180), (d) => weekday(d.date));
  const wdMed = Array.from({ length: 7 }, (_, k) => median((wd.get(k) ?? []).map((d) => d.kwh)));
  const weekdays = wd.size === 7 ? wdMed.map((v) => v / mean(wdMed)) : new Array<number>(7).fill(1);
  const shapeWork = dayShape(x.days, work.slice(-60).map((d) => d.date));
  const solar = solarShape(x.days), bill = billTerms(x.bills);
  const source = normal.source + (filled.length && normal.from === 'bills' ? `; ${filled.join(', ')} from the plant's utility sheet` : '');
  return {
    id: x.id, label: x.label, name: x.name, connectedMw: x.connectedMw, daily, billMonths: bills,
    normalKwh: normal.kwh, normalSource: source, hints: normal.hints, hintSource: normal.hintSource,
    weekday: weekdays, typicalKwh: typical, offKwh: off.length >= 3 ? median(off.map((d) => d.kwh)) : 0.35 * typical,
    shapeWork, shapeOff: off.length >= 5 ? dayShape(x.days, off.slice(-60).map((d) => d.date)) : shapeWork,
    solarP50: solar.p50, solarP90: solar.p90, solarNote: solar.note, bill, billTod: x.billTod, landed,
    notes: [
      { key: 'normal_month', value: `${n0(normal.kwh / 1000)} MWh`, source, effect: 'Normal = this; Lean × 0.95; High × 1.10' },
      { key: 'daily_pattern', value: `${work.length} trusted working days, ${off.length} off days`, source: 'Ergos meter', effect: 'weekday pattern, 96-block shape, off-day load' },
      { key: 'solar', value: `${n0(sum(solar.p50))} kWh a day`, source: solar.note, effect: 'settles in the same bill, so it is taken out of each ToD cap' },
      { key: 'bill_terms', value: `PF ${bill.pf}, FPPA ${bill.fppaPct}%, ED ${bill.edPct}%, rebate ${bill.rebatePct}%`, source: bill.month ? `bill for ${bill.month}` : 'no bill yet: defaults', effect: 'grid tariff avoided per kWh' },
      { key: 'landed_cost', value: `clearing price + ₹${landed.perKwh.toFixed(4)}/kWh + ₹${n0(landed.perDay)} a day; loss factor ${landed.lossFactor.toFixed(4)}`, source: landed.source, effect: `cost per purchased kWh; includes CSS ₹${landed.cssPerKwh.toFixed(3)}` },
    ],
  };
}

/** The month before `month` as kWh a day: its bill, else its trusted meter days (at least 7). */
export function prevMonthLevel(p: Plant, month: string): { kwhDay: number | null; source: string } {
  const prev = shiftMonth(month, -1);
  const bill = p.billMonths.find((b) => b.month === prev);
  if (bill) return { kwhDay: bill.kwh / new Date(Date.UTC(Number(prev.slice(0, 4)), Number(prev.slice(5, 7)), 0)).getUTCDate(), source: `${prev} bill` };
  const m = p.daily.filter((d) => d.month === prev), u = m.filter((d) => d.usable);
  if (u.length >= 7) return { kwhDay: mean(u.map((d) => d.kwh)), source: `${prev} meter, ${u.length} trusted days` };
  if (m.length && p.typicalKwh > 0) {
    return { kwhDay: null, source: `${monthName(prev)} meter not trusted: it reads ${n0(median(m.map((d) => d.kwh)) / 1000)} MWh a day against about ${n0(p.typicalKwh / 1000)} normally, and there is no ${monthName(prev)} bill yet` };
  }
  return { kwhDay: null, source: `no data for ${prev}` };
}
