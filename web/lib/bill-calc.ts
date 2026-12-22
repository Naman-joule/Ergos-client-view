// The DISCOM bill (PVVNL Open Access Adjustment Bill) recalculated from its own printed figures, laid out as the bill
// prints it: consumption details by ToD, energy charge calculations, arrears, other charges, other adjustments and the
// bill details. Each line is worked out from the printed figures its formula takes, so one wrong figure shows up on
// its own line instead of spreading through the rest. A line with no formula (or whose inputs weren't read) is shown as
// printed and not checked. For a month with no bill yet the same layout runs on the estimate (bill-estimate.ts), with
// nothing printed to compare. Pure, so the node:test suite can load it.

import type { BillHeaderIn, BillSavings, BillTodIn } from './bill-savings.ts';
import { CSS_RATE } from './settled.ts';

/**
 * The open access behind a bill slot, from the OA month's trades and UPSLDC's energy account (bill-savings.ts):
 * IEX bought and after the CTU loss, solar generation scheduled (UPSLDC's B), UPSLDC's share at the state periphery
 * after the STU loss, and the cross-subsidy surcharge on the IEX units delivered.
 */
export interface OaSlotIn {
  tod: number;
  /** IEX bought in each of the slot's UPSLDC periods, kWh (their sum is iexBoughtKwh) */
  periodKwh?: number[];
  iexBoughtKwh: number; iexAfterCtuKwh: number;
  /** UPSLDC's inter-state (A) and intra-state (B) shares, kWh before the STU loss */
  aKwh: number; solarKwh: number;
  peripheryKwh: number;
  /** IEX left after the CTU, STU and wheeling losses: the units CSS is charged on (solar pays none) */
  iexDeliveredKwh: number;
  cssRs: number;
}

/** The open access behind each slot of a bill whose savings were worked out. */
export function oaFromSavings(sv: BillSavings): OaSlotIn[] {
  return sv.slots.map((sl) => {
    const ps = sv.periods.filter((p) => p.tod === sl.tod);
    return {
      tod: sl.tod,
      periodKwh: ps.map((p) => p.tradeKwh),
      iexBoughtKwh: ps.reduce((a, p) => a + p.tradeKwh, 0),
      iexAfterCtuKwh: ps.reduce((a, p) => a + p.tradeAfterCtuKwh, 0),
      aKwh: sl.aKwh, solarKwh: sl.bKwh, peripheryKwh: sl.upsldcPeripheryKwh,
      iexDeliveredKwh: sl.aKwh * (1 - sv.stu) * (1 - sv.lineLoss),
      cssRs: sl.aKwh * (1 - sv.stu) * (1 - sv.lineLoss) * CSS_RATE,
    };
  });
}

/** The bill's header figures: the reading row carries these besides the charges. */
export interface BillCalcReading extends BillHeaderIn {
  current_bill_rs: number | null;
  billable_demand_kva: number | null;
  fixed_rate_per_kva: number | null;
}

/** ₹ within 0.5% (or ₹1), the same tolerance the reconciliation uses. */
export const moneyAgrees = (printed: number, app: number) => Math.abs(printed - app) <= Math.max(1, Math.abs(printed) * 0.005);
/** a bill's own arithmetic, ₹: within ₹1 or 0.01% (the bill works to the paisa, so this only allows for rounding) */
export const billRsAgrees = (printed: number, calc: number) => Math.abs(printed - calc) <= Math.max(1, Math.abs(printed) * 0.0001);
/** rates and percentages within 0.01 */
export const rateAgrees = (printed: number, app: number) => Math.abs(printed - app) <= 0.01;

export type CalcStatus = 'match' | 'mismatch' | 'unchecked' | 'estimated';
export type CalcUnit = 'rs' | 'kvah' | 'kwh' | 'rate' | 'pct';

export interface CalcLine {
  /** the figure's key, as the bill reader names it where it reads one (energy, tod.2.billable_kvah …) */
  key: string;
  label: string;
  unit: CalcUnit;
  /** as printed on the bill; null when not printed, not read, or an estimate */
  printed: number | null;
  /** worked out from the bill's other printed figures; null when there is no formula or its inputs are missing */
  calc: number | null;
  status: CalcStatus;
  formula: string;
  /** the calculation and the values it is done on, shown on hover */
  working?: Working;
}

/** A calculation, the values it takes (named, with their units) and its result: "E = B + C − D", B = 22,025 kWh … */
export interface Working { expr: string; inputs: { name: string; value: string }[]; result: string; note?: string }
/** one line of text, for tests and plain-text use: "E = B + C − D: B 22,025 kWh, … → 1,39,492.699 kWh" */
export const workingText = (w: Working) => `${w.expr}: ${w.inputs.map((i) => `${i.name} ${i.value}`).join(', ')} → ${w.result}`;

/** A ToD row as read from the bill: the reader also keeps the OA month's consumption and the kWh after line loss. */
export type BillCalcTod = BillTodIn & { prev_kvah?: number | null; available_kwh?: number | null };

export interface CalcSlot {
  tod: number; label: string;
  /** The open access behind the slot (OA month): IEX bought, CTU loss, CSS on IEX, solar generated, STU loss; and the
   *  wheeling (line) loss between the periphery and the plant. Not printed on the bill; '—' without UPSLDC data. */
  iexKwh: CalcLine; ctuLossKwh: CalcLine; iexAfterCtuKwh: CalcLine; iexDeliveredKwh: CalcLine; cssRs: CalcLine; solarKwh: CalcLine; stuLossKwh: CalcLine; wheelingLossKwh: CalcLine;
  /** CTU + STU + line loss (the savings sheet's D), and the units available for adjustment as the sheet works them out:
   *  E = IEX + solar − D, F = E ÷ PF. Each shows the bill's printed figure, checked against UPSLDC's account. */
  totalLossKwh: CalcLine; oaAvailableKwh: CalcLine; oaAvailableKvah: CalcLine;
  /** Consumption details: monthly consumption, OA at periphery, available for consumer, adjustable OA units, billable */
  prevKvah: CalcLine; consumptionKvah: CalcLine; peripheryKwh: CalcLine; availableKwh: CalcLine; availableKvah: CalcLine;
  extraPrevKvah: CalcLine; toAdjustKvah: CalcLine; adjustedKvah: CalcLine; billableKvah: CalcLine;
  /** Energy charge calculations */
  slabPct: CalcLine; rate: CalcLine; amount: CalcLine;
}

export interface CalculatedBill {
  estimated: boolean;
  lineLossPct: number | null; powerFactor: number | null;
  slots: CalcSlot[];
  /** the consumption table's totals row: the sum of each column, as printed where all of it was read */
  totals: { iexKwh: number | null; ctuLossKwh: number | null; iexAfterCtuKwh: number | null; iexDeliveredKwh: number | null; cssRs: number | null; solarKwh: number | null; stuLossKwh: number | null;
    wheelingLossKwh: number | null; totalLossKwh: number | null; amountRs: number | null; prevKvah: number | null; consumptionKvah: number | null; peripheryKwh: number | null; availableKwh: number | null;
    availableKvah: number | null; extraPrevKvah: number | null; toAdjustKvah: number | null; adjustedKvah: number | null; billableKvah: number | null };
  /** adjusted units ÷ the OA month's consumption, %; and the adjusted units in kWh (× PF) */
  utilisationPct: number | null; kwhEquivalent: number | null;
  arrears: CalcLine[];
  charges: CalcLine[];
  adjustments: CalcLine[];
  details: CalcLine[];
  /** figures with both a printed and a calculated value, and how many of them agree */
  summary: { checked: number; matched: number; mismatched: number };
  /** the bill's units available for adjustment (E) against UPSLDC's account, slot by slot (not in `summary`) */
  oaCheck: { checked: number; matched: number };
}

const isNum = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);
const z = (v: number | null | undefined) => (isNum(v) ? v : 0);
/** a value worked out from inputs, null when any of them is missing */
const from = <T extends (number | null | undefined)[]>(inputs: T, f: (...v: number[]) => number): number | null =>
  (inputs.every(isNum) ? f(...(inputs as number[])) : null);
/** kVAh and kWh: within 1 unit or 0.1% (the bill works to three decimals) */
const unitsAgree = (printed: number, calc: number) => Math.abs(printed - calc) <= Math.max(1, Math.abs(printed) * 0.001);
/** a number for a worked calculation, Indian grouping, up to `dp` decimals */
const N = (v: number | null | undefined, dp = 3, min = 0) => (isNum(v)
  ? (v < 0 ? '−' : '') + Math.abs(v).toLocaleString('en-IN', { minimumFractionDigits: min, maximumFractionDigits: dp }) : '?');
/** rupees, to the paisa */
const R = (v: number | null | undefined) => N(v, 2, 2);
const kwh = (v: number | null | undefined) => `${N(v)} kWh`;
const kva = (v: number | null | undefined) => `${N(v)} kVAh`;
const rs = (v: number | null | undefined) => (isNum(v) && v < 0 ? `−₹${R(-v)}` : `₹${R(v)}`);
const pc = (v: number | null | undefined) => `${N(v, 2)}%`;
const tariff = (v: number | null | undefined) => `₹${N(v, 3)}/kVAh`;
const W = (expr: string, inputs: [string, string][], result: string, note?: string): Working =>
  ({ expr, inputs: inputs.map(([name, value]) => ({ name, value })), result, note });
/** a total: each of its parts, named, added up */
export const sumWorking = (expr: string, parts: [string, number | null | undefined][], unit: 'kwh' | 'kvah' | 'rs'): Working | undefined => {
  if (!parts.length || !parts.every(([, v]) => isNum(v))) return undefined;
  const f = unit === 'rs' ? rs : unit === 'kvah' ? kva : kwh;
  return W(expr, parts.map(([n, v]) => [n, f(v)]), f(parts.reduce((a, [, v]) => a + (v as number), 0)));
};
const sumOf = (v: (number | null | undefined)[]) => (v.length && v.every(isNum) ? v.reduce<number>((a, x) => a + (x as number), 0) : null);

export function calculateBill(r: BillCalcReading, todIn: BillCalcTod[], { estimated = false, oa = [] as OaSlotIn[] } = {}): CalculatedBill {
  const line = (key: string, label: string, unit: CalcUnit, printed: number | null | undefined, calc: number | null, formula: string,
    agree?: (p: number, c: number) => boolean): CalcLine => {
    const p = isNum(printed) ? printed : null;
    // an estimate prints nothing: its inputs are the estimate's own figures
    if (estimated) return { key, label, unit, printed: null, calc: calc ?? p, status: 'estimated', formula };
    if (p == null || calc == null) return { key, label, unit, printed: p, calc, status: 'unchecked', formula: calc == null && p != null ? formula || 'as printed' : formula };
    const ok = agree ? agree(p, calc) : unit === 'rate' || unit === 'pct' ? rateAgrees(p, calc) : unit === 'rs' ? billRsAgrees(p, calc) : unitsAgree(p, calc);
    return { key, label, unit, printed: p, calc, status: ok ? 'match' : 'mismatch', formula };
  };
  const loss = isNum(r.line_loss_pct) ? r.line_loss_pct : null;
  const pf = isNum(r.power_factor) && r.power_factor > 0 ? r.power_factor : null;
  const tod = [...todIn].sort((a, b) => a.tod - b.tod);
  // the Normal rate: the slot billed at 0% (the others are it ± their ToD %)
  const normal = tod.find((t) => t.slab_pct === 0 && isNum(t.rate))?.rate ?? null;

  // Adjustable open access units, slot by slot, the way the DISCOM works them out:
  //   extra purchased = what reached the plant beyond the slot's consumption in the OA month (it isn't adjusted);
  //   to be adjusted  = available − extra purchased, i.e. the smaller of the two;
  //   final           = the smaller of that and this month's consumption in the slot. Some bills credit what a slot
  //                     can't use this month (its surplus) to another slot ("handle surplus TOD unit", e.g. 155's
  //                     October 2026 bill): a slot printed above its own figure is checked against the surplus the
  //                     other slots left, never credited more than that or than its consumption.
  const pick = (printed: number | null | undefined, calc: number | null) => (estimated ? calc ?? printed ?? null : printed ?? calc);
  const work = tod.map((t) => {
    const availableKwh = from([t.oa_periphery_kwh, loss], (p, l) => p * (1 - l / 100));
    const availableKvah = from([pick(t.available_kwh, availableKwh), pf], (a, f) => a / f);
    const kvah = pick(t.available_kvah, availableKvah);
    const extra = isNum(t.prev_kvah) ? from([kvah], (a) => Math.max(0, a - t.prev_kvah!)) : estimated ? 0 : null;
    const toAdjust = from([kvah, pick(t.extra_prev_kvah, extra)], (a, e) => a - e);
    const own = from([toAdjust, t.consumption_kvah], (a, c) => Math.min(a, c));
    const surplus = from([toAdjust, own], (a, o) => a - o);
    return { t, availableKwh, availableKvah, kvah, extra, extraUsed: pick(t.extra_prev_kvah, extra), toAdjust, own, surplus, credit: 0 };
  });
  let surplus = estimated ? 0 : work.reduce((a, w) => a + z(w.surplus), 0);
  for (const w of work) {
    if (surplus <= 0 || !isNum(w.own) || !isNum(w.t.consumption_kvah) || !isNum(w.t.adjusted_kvah)) continue;
    w.credit = Math.max(0, Math.min(w.t.adjusted_kvah - w.own, surplus, w.t.consumption_kvah - w.own));
    surplus -= w.credit;
  }

  const slots: CalcSlot[] = work.map(({ t, availableKwh, availableKvah, kvah, extra, extraUsed, toAdjust, own, credit }) => {
    const k = (f: string) => `tod.${t.tod}.${f}`;
    const name = `TOD-${t.tod}${t.hours ? ` (${t.hours})` : ''}`;
    const adjusted = from([own], (o) => o + credit);
    const adj = pick(t.adjusted_kvah, adjusted);
    const o = oa.find((x) => x.tod === t.tod);
    const periphery = pick(t.oa_periphery_kwh, o?.peripheryKwh ?? null);
    const sl: CalcSlot = {
      tod: t.tod, label: name,
      iexKwh: line(k('iex_kwh'), `${name} IEX purchased`, 'kwh', null, o?.iexBoughtKwh ?? null, 'the OA month’s IEX trades in the slot’s UPSLDC periods'),
      // IEX bought less UPSLDC's inter-state schedule (A): Grid-India's variable CTU loss, as UPSLDC accounts it, so the
      // sheet's row adds up (B + C − D = E) to what UPSLDC delivers
      ctuLossKwh: line(k('ctu_loss_kwh'), `${name} CTU loss`, 'kwh', null, o ? o.iexBoughtKwh - o.aKwh : null, 'IEX purchased − UPSLDC’s inter-state schedule (A): the variable CTU transmission loss'),
      iexDeliveredKwh: line(k('iex_delivered_kwh'), `${name} IEX delivered`, 'kwh', null, o?.iexDeliveredKwh ?? null,
        `UPSLDC’s IEX share (after CTU) × (1 − STU loss) × (1 − ${loss ?? '?'}% line loss); solar is left out`),
      cssRs: line(k('css_rs'), `${name} CSS on IEX`, 'rs', null, o?.cssRs ?? null, `IEX delivered × ₹${CSS_RATE}/kWh cross-subsidy surcharge; not charged on solar`),
      iexAfterCtuKwh: line(k('iex_after_ctu_kwh'), `${name} IEX after CTU loss`, 'kwh', null, o?.aKwh ?? null,
        'UPSLDC’s inter-state schedule (A) for the slot: IEX purchased less the CTU loss, as UPSLDC accounts it'),
      solarKwh: line(k('solar_kwh'), `${name} solar generated`, 'kwh', null, o?.solarKwh ?? null, 'UPSLDC’s intra-state share (B): solar scheduled to the plant'),
      stuLossKwh: line(k('stu_loss_kwh'), `${name} STU loss`, 'kwh', null, o ? o.aKwh + o.solarKwh - o.peripheryKwh : null, '(IEX after CTU + solar) − UPSLDC’s share after the STU loss'),
      wheelingLossKwh: line(k('wheeling_loss_kwh'), `${name} line loss`, 'kwh', null, from([o ? o.peripheryKwh : periphery, loss], (p, l) => (p * l) / 100),
        `${loss ?? '?'}% line loss on the units reaching the periphery (IEX after CTU and solar, less the STU loss)`),
      totalLossKwh: line(k('total_loss_kwh'), `${name} total loss`, 'kwh', null,
        o && isNum(loss) ? o.iexBoughtKwh - o.aKwh + (o.aKwh + o.solarKwh - o.peripheryKwh) + (o.peripheryKwh * loss) / 100 : null, 'CTU + STU + line loss'),
      // the sheet's E and F from UPSLDC's account, against the bill's printed figures: ✓ within 0.5%, as on the
      // Reconciliation card. Counted apart from the bill's own arithmetic (oaCheck): a gap is UPSLDC against the bill.
      oaAvailableKwh: line(k('available_kwh'), `${name} units available for adjustment`, 'kwh', t.available_kwh,
        o && isNum(loss) ? o.peripheryKwh * (1 - loss / 100) : null, 'IEX + solar − total loss (UPSLDC’s account); ✓ within 0.5% of the bill',
        (p, c) => Math.abs(p - c) <= Math.max(1, Math.abs(p) * 0.005)),
      oaAvailableKvah: line(k('available_kvah'), `${name} units available for adjustment, kVAh`, 'kvah', t.available_kvah,
        o && isNum(loss) && pf ? (o.peripheryKwh * (1 - loss / 100)) / pf : null, `units available (kWh) ÷ ${pf ?? '?'} power factor; ✓ within 0.5% of the bill`,
        (p, c) => Math.abs(p - c) <= Math.max(1, Math.abs(p) * 0.005)),
      prevKvah: line(k('prev_kvah'), `${name} monthly consumption, OA month`, 'kvah', t.prev_kvah, null, ''),
      consumptionKvah: line(k('consumption_kvah'), `${name} monthly consumption`, 'kvah', t.consumption_kvah, null, ''),
      // checked against UPSLDC's account (IEX after CTU + solar − STU loss), within 0.5% as on the Reconciliation card.
      // It is counted apart from the bill's own arithmetic (summary.periphery): a gap here is UPSLDC against the bill.
      peripheryKwh: line(k('oa_periphery_kwh'), `${name} OA units at periphery`, 'kwh', t.oa_periphery_kwh, o?.peripheryKwh ?? null,
        'IEX after CTU + solar generated − STU loss (UPSLDC’s account); ✓ within 0.5%',
        (p, c) => Math.abs(p - c) <= Math.max(1, Math.abs(p) * 0.005)),
      availableKwh: line(k('available_kwh'), `${name} available, considering line loss`, 'kwh', t.available_kwh, availableKwh,
        `OA at periphery × (1 − ${loss ?? '?'}% line loss)`),
      availableKvah: line(k('available_kvah'), `${name} available, kVAh`, 'kvah', t.available_kvah, availableKvah,
        `available kWh ÷ ${pf ?? '?'} power factor`),
      extraPrevKvah: line(k('extra_prev_kvah'), `${name} extra purchased OA in the OA month`, 'kvah', t.extra_prev_kvah, extra,
        'available kVAh beyond the slot’s consumption in the OA month'),
      toAdjustKvah: line(k('to_adjust_kvah'), `${name} OA units to be adjusted`, 'kvah', null, toAdjust, 'available kVAh − extra purchased'),
      adjustedKvah: line(k('adjusted_kvah'), `${name} final adjustable units`, 'kvah', t.adjusted_kvah, adjusted,
        credit > 0 ? `the OA units to be adjusted, plus ${Math.round(credit).toLocaleString('en-IN')} kVAh surplus credited from other slots`
          : 'the smaller of the OA units to be adjusted and the month’s consumption'),
      billableKvah: line(k('billable_kvah'), `${name} billable consumption`, 'kvah', t.billable_kvah,
        from([t.consumption_kvah, adj], (c, a) => c - a), 'consumption − final adjustable units'),
      slabPct: line(k('slab_pct'), `${name} ToD %`, 'pct', t.slab_pct, null, ''),
      rate: line(k('rate'), `${name} rate`, 'rate', t.rate, from([normal, t.slab_pct], (n, s) => n * (1 + s / 100)),
        `Normal rate ${normal ?? '?'} × (1 ${z(t.slab_pct) < 0 ? '−' : '+'} ${Math.abs(z(t.slab_pct))}%)`),
      amount: line(k('amount'), `${name} amount`, 'rs', t.amount_rs,
        from([pick(t.billable_kvah, from([t.consumption_kvah, adj], (c, a) => c - a)), t.rate], (u, x) => u * x), 'billable units × rate'),
    };
    // the calculation behind each figure and the values it takes, for the hover
    const w = (l: CalcLine, x: Working | false | null | undefined) => { if (x) l.working = x; };
    if (o) {
      const ctu = o.iexBoughtKwh - o.aKwh, stu = o.aKwh + o.solarKwh - o.peripheryKwh;
      const ps = o.periodKwh ?? [];
      w(sl.iexKwh, ps.length > 1 && ps.length <= 8
        ? sumWorking('B = IEX bought in each of the slot’s periods, added up', ps.map((v, i) => [`Period ${i + 1}`, v]), 'kwh')
        : W('B = IEX bought in the slot’s UPSLDC periods (OA month)', [['IEX trades in the slot', kwh(o.iexBoughtKwh)]], kwh(o.iexBoughtKwh)));
      w(sl.ctuLossKwh, W('CTU loss = IEX units (B) − UPSLDC inter-state schedule (A)',
        [['IEX units (B)', kwh(o.iexBoughtKwh)], ['UPSLDC inter-state schedule (A)', kwh(o.aKwh)]], kwh(ctu),
        o.iexBoughtKwh ? `${pc((ctu / o.iexBoughtKwh) * 100)} of the IEX units` : undefined));
      w(sl.iexAfterCtuKwh, W('A = UPSLDC inter-state schedule', [['UPSLDC inter-state schedule (A)', kwh(o.aKwh)]], kwh(o.aKwh)));
      w(sl.solarKwh, W('C = UPSLDC intra-state schedule (solar)', [['UPSLDC intra-state schedule', kwh(o.solarKwh)]], kwh(o.solarKwh)));
      w(sl.stuLossKwh, W('STU loss = (IEX after CTU + solar units) − units reaching the periphery',
        [['IEX after CTU (UPSLDC A)', kwh(o.aKwh)], ['Solar units (C)', kwh(o.solarKwh)], ['Units reaching the periphery (UPSLDC)', kwh(o.peripheryKwh)]], kwh(stu),
        o.aKwh + o.solarKwh ? `${pc((stu / (o.aKwh + o.solarKwh)) * 100)} of IEX after CTU + solar` : undefined));
      if (isNum(loss)) {
        const ll = (o.peripheryKwh * loss) / 100, d = ctu + stu + ll, e = o.iexBoughtKwh + o.solarKwh - d;
        w(sl.wheelingLossKwh, W('Line loss = units reaching the periphery × line loss %',
          [['Units reaching the periphery (UPSLDC)', kwh(o.peripheryKwh)], ['Line loss % (bill)', pc(loss)]], kwh(ll)));
        w(sl.totalLossKwh, W('D = CTU loss + STU loss + line loss', [['CTU loss', kwh(ctu)], ['STU loss', kwh(stu)], ['Line loss', kwh(ll)]], kwh(d)));
        w(sl.oaAvailableKwh, W('E = B + C − D', [['IEX units (B)', kwh(o.iexBoughtKwh)], ['Solar units (C)', kwh(o.solarKwh)], ['Total loss (D)', kwh(d)]], kwh(e)));
        if (pf) w(sl.oaAvailableKvah, W('F = E ÷ power factor', [['Units available (E)', kwh(e)], ['Power factor (bill)', N(pf)]], kva(e / pf)));
        w(sl.iexDeliveredKwh, W('IEX delivered = A × (1 − STU loss %) × (1 − line loss %)', [['IEX after CTU (A)', kwh(o.aKwh)], ['Line loss %', pc(loss)]], kwh(o.iexDeliveredKwh)));
      }
      w(sl.cssRs, W('CSS = IEX delivered × CSS rate', [['IEX delivered', kwh(o.iexDeliveredKwh)], ['CSS rate', `₹${CSS_RATE}/kWh`]], rs(o.cssRs)));
    } else if (isNum(periphery) && isNum(loss)) {
      w(sl.wheelingLossKwh, W('Line loss = OA units at periphery × line loss %', [['OA units at periphery (bill)', kwh(periphery)], ['Line loss % (bill)', pc(loss)]], kwh((periphery * loss) / 100)));
    }
    w(sl.consumptionKvah, isNum(t.consumption_kvah) && W('A = the slot’s metered consumption this month', [['Monthly consumption (bill)', kva(t.consumption_kvah)]], kva(t.consumption_kvah)));
    w(sl.prevKvah, isNum(t.prev_kvah) && W('Consumption in the OA month', [['Monthly consumption, OA month (bill)', kva(t.prev_kvah)]], kva(t.prev_kvah)));
    w(sl.peripheryKwh, isNum(periphery) && W('OA units at periphery', [['OA units at periphery', kwh(periphery)]], kwh(periphery)));
    w(sl.availableKwh, isNum(t.oa_periphery_kwh) && isNum(availableKwh) && W('Available = OA units at periphery × (1 − line loss %)',
      [['OA units at periphery (bill)', kwh(t.oa_periphery_kwh)], ['Line loss % (bill)', pc(loss)]], kwh(availableKwh)));
    const avk = pick(t.available_kwh, availableKwh);
    w(sl.availableKvah, isNum(avk) && isNum(availableKvah) && W('Available kVAh = available kWh ÷ power factor',
      [['Available for consumer', kwh(avk)], ['Power factor (bill)', N(pf)]], kva(availableKvah)));
    w(sl.extraPrevKvah, isNum(extra) && isNum(t.prev_kvah) && isNum(kvah) && W('Extra purchased OA = what reached the plant beyond the OA month’s consumption',
      [['Available for consumer', kva(kvah)], ['Monthly consumption, OA month', kva(t.prev_kvah)]], kva(extra)));
    w(sl.toAdjustKvah, isNum(toAdjust) && W('To be adjusted = available − extra purchased OA', [['Available for consumer', kva(kvah)], ['Extra purchased OA', kva(extraUsed)]], kva(toAdjust)));
    w(sl.adjustedKvah, isNum(adjusted) && W(`Adjusted = the smaller of the units to be adjusted and this month’s consumption${credit > 0 ? ', plus surplus from other slots' : ''}`,
      [['OA units to be adjusted', kva(toAdjust)], ['Monthly consumption (A)', kva(t.consumption_kvah)], ...(credit > 0 ? [['Surplus from other slots', kva(credit)] as [string, string]] : [])], kva(adjusted)));
    const billable = from([t.consumption_kvah, adj], (c, a) => c - a);
    w(sl.billableKvah, isNum(billable) && W('Billable = A − units adjusted',
      [['Monthly consumption (A)', kva(t.consumption_kvah)], ['Units adjusted (bill)', kva(adj)]], kva(billable),
      isNum(avk) && isNum(adj) && isNum(pf) && Math.abs(avk / pf - adj) > 1 ? 'The bill adjusts less than F: see the extra purchased OA' : undefined));
    w(sl.slabPct, isNum(t.slab_pct) && W('ToD % on the Normal rate', [['ToD % (bill)', pc(t.slab_pct)]], pc(t.slab_pct)));
    w(sl.rate, isNum(sl.rate.calc) && W('Grid tariff = Normal rate × (1 + ToD %)',
      [['Normal rate (the 0% slot)', tariff(normal)], ['ToD %', pc(t.slab_pct)]], tariff(sl.rate.calc)));
    const units = pick(t.billable_kvah, billable);
    w(sl.amount, isNum(sl.amount.calc) && W('Amount = billable consumption × grid tariff',
      [['Billable consumption', kva(units)], ['Grid tariff', tariff(t.rate)]], rs(sl.amount.calc)));
    return sl;
  });

  const col = (f: (s: CalcSlot) => CalcLine) => sumOf(slots.map((s) => { const l = f(s); return estimated ? l.calc : l.printed ?? l.calc; }));
  const totals = {
    iexKwh: col((s) => s.iexKwh), ctuLossKwh: col((s) => s.ctuLossKwh), iexAfterCtuKwh: col((s) => s.iexAfterCtuKwh), iexDeliveredKwh: col((s) => s.iexDeliveredKwh), cssRs: col((s) => s.cssRs), solarKwh: col((s) => s.solarKwh),
    stuLossKwh: col((s) => s.stuLossKwh), wheelingLossKwh: col((s) => s.wheelingLossKwh), totalLossKwh: col((s) => s.totalLossKwh), amountRs: col((s) => s.amount),
    prevKvah: col((s) => s.prevKvah), consumptionKvah: col((s) => s.consumptionKvah), peripheryKwh: col((s) => s.peripheryKwh),
    availableKwh: col((s) => s.availableKwh), availableKvah: col((s) => s.availableKvah), extraPrevKvah: col((s) => s.extraPrevKvah),
    toAdjustKvah: col((s) => s.toAdjustKvah), adjustedKvah: col((s) => s.adjustedKvah), billableKvah: col((s) => s.billableKvah),
  };

  // charges: each from the printed figures it takes (a figure not printed falls back to its calculated value)
  const energyCalc = sumOf(slots.map((s) => (estimated ? s.amount.calc : s.amount.printed ?? s.amount.calc)));
  const energy = estimated ? energyCalc : r.energy_rs ?? energyCalc;
  const fixedCalc = from([r.fixed_rate_per_kva, r.billable_demand_kva], (x, d) => x * d);
  const fixed = estimated ? fixedCalc ?? r.fixed_rs : r.fixed_rs ?? fixedCalc;
  const base = from([energy], (e) => e + z(fixed) + z(r.minimum_rs));
  const fppaCalc = from([base, r.fppa_pct], (b, p) => (b * p) / 100);
  const fppa = estimated ? fppaCalc : r.fppa_rs ?? fppaCalc;
  const edPct = r.ed_rs === 0 ? 0 : r.ed_pct;
  const edCalc = from([base, edPct], (b, p) => ((b + z(fppa)) * p) / 100);
  const ed = estimated ? edCalc : r.ed_rs ?? edCalc;
  const chargesCalc = from([energy, ed], (e, d) => e + z(fixed) + z(r.minimum_rs) + z(r.excess_demand_rs) + z(r.low_pf_rs) + d + z(r.lpsc_rs));
  // Two bill layouts. PVVNL (A65 and most plants): the current bill leaves FPPA out and the net payable adds it.
  // Others (Sandila): FPPA is inside the printed current bill, and the net payable is the current bill + arrears,
  // printed before or after the due-date rebate. The layout is taken from the printed figures.
  const near = (a: number | null, b: number | null) => isNum(a) && isNum(b) && Math.abs(a - b) <= 2;
  const fppaInside = !estimated && isNum(chargesCalc) && isNum(fppa) && !near(chargesCalc, r.current_bill_rs)
    && near(chargesCalc + fppa, r.current_bill_rs);
  const currentCalc = fppaInside ? from([chargesCalc, fppa], (c, f) => c + f) : chargesCalc;
  const current = estimated ? currentCalc : r.current_bill_rs ?? currentCalc;
  const otherAdj = fppaInside ? z(r.arrear_rs) : from([fppa], (f) => f + z(r.arrear_rs));
  const rebateCalc = from([base, r.rebate_pct], (b, p) => ((b + z(fppa)) * p) / 100);
  const rebatePrinted = isNum(r.rebate_rs) ? Math.abs(r.rebate_rs) : null;
  const rebate = estimated ? rebateCalc : rebatePrinted ?? rebateCalc;
  const netBefore = from([current, otherAdj], (c, o) => c + o);
  // on the FPPA-inside layout the printed net payable may already have the rebate taken off (rounded to the rupee)
  const netAfterRebate = fppaInside && isNum(netBefore) && isNum(rebate) && rebate > 0
    && !near(netBefore, r.net_payable_rs) && near(netBefore - rebate, r.net_payable_rs);
  const netCalc = netAfterRebate ? from([netBefore, rebate], (n, b) => n - b) : netBefore;
  const net = estimated ? netCalc : r.net_payable_rs ?? netCalc;

  const arrears = [line('arrear', 'Total arrear', 'rs', r.arrear_rs, null, '')];
  const charges = [
    line('energy', 'Energy charges', 'rs', r.energy_rs, energyCalc, 'the sum of the ToD amounts'),
    line('fixed', `Fixed charges${isNum(r.fixed_rate_per_kva) ? ` @Rs. ${r.fixed_rate_per_kva}/KVA` : ''}`, 'rs', r.fixed_rs, fixedCalc,
      `₹${r.fixed_rate_per_kva ?? '?'}/kVA × ${r.billable_demand_kva ?? '?'} kVA billable demand`),
    line('minimum', 'Minimum charges', 'rs', r.minimum_rs, null, ''),
    line('excess_demand', 'Excess demand charges', 'rs', r.excess_demand_rs, null, 'not recalculated: the actual demand isn’t read from the bill'),
    line('ed', `Electricity duty${isNum(edPct) ? ` @${edPct}%` : ''}`, 'rs', r.ed_rs, edCalc, `${edPct ?? '?'}% × (energy + fixed + minimum + FPPA)`),
    line('low_pf', 'Low power factor surcharge', 'rs', r.low_pf_rs, null, ''),
    line('lpsc', 'Late payment surcharge', 'rs', r.lpsc_rs, null, ''),
    line('current_bill', 'Current bill amount', 'rs', r.current_bill_rs, currentCalc, fppaInside
      ? 'energy + fixed + minimum + excess demand + ED + low PF + late payment + FPPA; on this bill FPPA is inside the current bill'
      : 'energy + fixed + minimum + excess demand + ED + low PF + late payment; FPPA is not in it, but added to the net payable'),
  ];
  const adjustments = [
    line('fppa', `FPPA surcharge${isNum(r.fppa_pct) ? ` @${r.fppa_pct}%` : ''}`, 'rs', r.fppa_rs, fppaCalc, `${r.fppa_pct ?? '?'}% × (energy + fixed + minimum)`),
  ];
  const details = [
    line('other_adjustment', fppaInside ? 'Other adjustment (arrears)' : 'Other adjustment (FPPA surcharges + arrears)', 'rs', null, otherAdj,
      fppaInside ? 'total arrear (FPPA is already in the current bill)' : 'FPPA + total arrear'),
    line('net_payable', 'Net payable amount', 'rs', r.net_payable_rs, netCalc,
      netAfterRebate ? 'current bill amount + other adjustment − due date rebate' : 'current bill amount + other adjustment'),
    line('rebate', `Due date rebate${isNum(r.rebate_pct) ? ` @${r.rebate_pct}%` : ''}`, 'rs', rebatePrinted, rebateCalc,
      `${r.rebate_pct ?? '?'}% × (energy + fixed + minimum + FPPA)`),
    line('payable_before_due', 'Amount payable before due date', 'rs', null, netAfterRebate ? net : from([net, rebate], (n, b) => n - b),
      netAfterRebate ? 'the net payable: the rebate is already taken off on this bill' : 'net payable − due date rebate'),
  ];

  // the calculation behind each charge and the values it takes, for the hover
  const w = (ls: CalcLine[], key: string, x: Working | false | null | undefined) => { const l = ls.find((y) => y.key === key); if (l && x) l.working = x; };
  const amounts = slots.map((s) => (estimated ? s.amount.calc : s.amount.printed ?? s.amount.calc));
  const min = z(r.minimum_rs) ? [['Minimum charges', rs(r.minimum_rs)] as [string, string]] : [];
  const baseIn: [string, string][] = [['Energy charges', rs(energy)], ['Fixed charges', rs(fixed)], ...min];
  const withMin = z(r.minimum_rs) ? ' + minimum' : '';
  w(charges, 'energy', isNum(energyCalc) && sumWorking('Energy charges = the ToD amounts, added up', slots.map((s, i) => [`${s.label} amount`, amounts[i]]), 'rs'));
  w(charges, 'fixed', isNum(fixedCalc) && W('Fixed charges = rate × billable demand',
    [['Fixed charge rate', `₹${N(r.fixed_rate_per_kva, 2)}/kVA`], ['Billable demand', `${N(r.billable_demand_kva)} kVA`]], rs(fixedCalc)));
  w(adjustments, 'fppa', isNum(fppaCalc) && W(`FPPA = FPPA % × (energy + fixed${withMin})`, [['FPPA %', pc(r.fppa_pct)], ...baseIn], rs(fppaCalc)));
  w(charges, 'ed', isNum(edCalc) && W(`Electricity duty = ED % × (energy + fixed${withMin} + FPPA)`, [['ED %', pc(edPct)], ...baseIn, ['FPPA', rs(fppa)]], rs(edCalc)));
  const parts = [['Energy charges', energy], ['Fixed charges', fixed], ['Minimum charges', r.minimum_rs], ['Excess demand charges', r.excess_demand_rs],
    ['Electricity duty', ed], ['Low power factor surcharge', r.low_pf_rs], ['Late payment surcharge', r.lpsc_rs]] as const;
  w(charges, 'current_bill', isNum(currentCalc) && (fppaInside
    ? W('Current bill = the charges above + FPPA (this bill puts FPPA inside the current bill)',
      [...parts.filter(([, v], i) => i < 1 || z(v)).map(([n, v]) => [n, rs(v)] as [string, string]), ['FPPA', rs(fppa)]], rs(currentCalc))
    : W('Current bill = the charges above, added up (FPPA isn’t in it)',
      parts.filter(([, v], i) => i < 1 || z(v)).map(([n, v]) => [n, rs(v)]), rs(currentCalc))));
  w(details, 'other_adjustment', isNum(otherAdj) && (fppaInside
    ? W('Other adjustment = total arrear (FPPA is already in the current bill)', [['Total arrear', rs(z(r.arrear_rs))]], rs(otherAdj))
    : W('Other adjustment = FPPA + total arrear', [['FPPA', rs(fppa)], ['Total arrear', rs(z(r.arrear_rs))]], rs(otherAdj))));
  w(details, 'net_payable', isNum(netCalc) && (netAfterRebate
    ? W('Net payable = current bill + other adjustment − due date rebate', [['Current bill amount', rs(current)], ['Other adjustment', rs(otherAdj)], ['Due date rebate', rs(rebate)]], rs(netCalc))
    : W('Net payable = current bill + other adjustment', [['Current bill amount', rs(current)], ['Other adjustment', rs(otherAdj)]], rs(netCalc))));
  w(details, 'rebate', isNum(rebateCalc) && W(`Rebate = rebate % × (energy + fixed${withMin} + FPPA)`, [['Rebate %', pc(r.rebate_pct)], ...baseIn, ['FPPA', rs(fppa)]], rs(rebateCalc)));
  w(details, 'payable_before_due', isNum(net) && isNum(rebate) && (netAfterRebate
    ? W('Payable before due date = the net payable (the rebate is already taken off)', [['Net payable', rs(net)]], rs(net))
    : W('Payable before due date = net payable − rebate', [['Net payable', rs(net)], ['Due date rebate', rs(rebate)]], rs(net - rebate))));
  w(arrears, 'arrear', isNum(r.arrear_rs) && W('As printed on the bill', [], rs(r.arrear_rs)));
  for (const l of [...charges, ...adjustments]) if (!l.working && l.calc == null && isNum(l.printed)) l.working = W('As printed on the bill', [], rs(l.printed));

  const all = [...slots.flatMap((s) => [s.prevKvah, s.consumptionKvah, s.availableKwh, s.availableKvah, s.extraPrevKvah,
    s.toAdjustKvah, s.adjustedKvah, s.billableKvah, s.slabPct, s.rate, s.amount]), ...arrears, ...charges, ...adjustments, ...details];
  const checked = all.filter((l) => l.status === 'match' || l.status === 'mismatch');
  const matched = checked.filter((l) => l.status === 'match').length;
  const pChecked = slots.map((s) => s.oaAvailableKwh).filter((l) => l.status === 'match' || l.status === 'mismatch');
  return {
    estimated, lineLossPct: loss, powerFactor: pf, slots, totals,
    utilisationPct: from([totals.adjustedKvah, totals.prevKvah], (a, p) => (p ? (a / p) * 100 : NaN)),
    kwhEquivalent: from([totals.adjustedKvah, pf], (a, f) => a * f),
    arrears, charges, adjustments, details,
    summary: { checked: checked.length, matched, mismatched: checked.length - matched },
    oaCheck: { checked: pChecked.length, matched: pChecked.filter((l) => l.status === 'match').length },
  };
}
