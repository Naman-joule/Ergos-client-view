import 'server-only';
import type { Query } from '../db';
import { buyRows } from './exchange';
import { STATEMENT_OF_PLANT } from './statement';
import { loadHistory } from './history';
import { summarise } from './billing';
import { istToday } from '../time';
import { fppaOverride, powerFactor } from '../settled';
import { addMonths } from '../bill-month';
import { once, tableExists } from './exists';

// What Realised savings needs for a bill's consumption (open-access) month besides UPSLDC's energy account:
//   - the DISCOM ToD tariff for that month, per 15-minute block (energy rate before duty, FPPCA %), from
//     app_bill_tariff, the same rows the Billing page prices with;
//   - the month's IEX cost, volume and solar from the Billing page's own figures (loadHistory → summarise), so
//     the two pages agree;
//   - the month's IEX trades: cleared volume and volume-weighted market clearing price;
//   - the month's IEX cost, day by day, from the first of:
//       1. the IEX Daily Obligation Reports uploaded for the plant (iex_obligation_amount, read from the PDFs:
//          every market's report for the day, their Totals = energy + CTU + STU + distribution + NLDC/SLDC
//          scheduling + IEX fees + GST);
//       2. ergOS's daily obligation statement (iex_tod_daily_obligation.iex_total_cost, the same parts; its CSS is a
//          separate column and not part of it);
//       3. the day's trades at their landed cost (no CSS either).
//     CSS is added in realisedSavings, on UPSLDC's settled inter-state units.

export interface TariffBlock { block: number; tod: string | null; baseRate: number | null; fppcaPct: number }

export interface ObligationParts {
  energy: number; ctu: number; stu: number; distribution: number;
  /** NLDC application + NLDC and SLDC scheduling and operating + any other charges */
  scheduling: number;
  fees: number; gst: number;
  /** the obligation report's total (₹, no CSS) */
  total: number;
}

export type ObligationSource = 'report' | 'statement';

export interface RealisedInputs {
  month: string;                                 // 'YYYY-MM', the open-access month (IEX, solar)
  tariffMonth: string;                           // 'YYYY-MM', the bill month: its FPPA prices the grid
  /** 'YYYY-MM', the month the bill is issued (consumption month + 1): its DISCOM ToD tariff, the master's slots
   *  and rates, prices each period. E.g. OA July → consumption August → issued September: September's ToD */
  todMonth: string;
  tariff: TariffBlock[];                         // empty when the plant has no tariff rows for the month
  /** the month the ToD rows were taken from ('YYYY-MM'), when it isn't `todMonth` */
  tariffFrom: string | null;
  /** power factor for the open-access month (lib/settled.ts powerFactor) */
  powerFactor: number;
  /** where app_bill_tariff's FPPCA % for the month came from, following its own order */
  fppa: {
    pct: number;
    source: 'override' | 'plant' | 'master' | 'plant-earlier' | 'none';
    /** with source 'override': what the tariff data had for the month */
    tariffPct: number | null;
    /** 'YYYY-MM' of the row used */
    from: string | null;
    /** e.g. "PVVNL HV-2(A)" */
    tariffName: string | null;
  };
  billing: {
    daysWithData: number;
    exchangeCostRs: number;                      // IEX landed cost incl. CSS, as on the Billing page
    exchangeKwh: number;                         // IEX kWh delivered to the plant (after OA losses)
    exchangeRate: number | null;                 // ₹/kWh landed
    solarKwh: number; solarUsedKwh: number; solarSurplusKwh: number;
  };
  trades: { clearedKwh: number; avgMcp: number | null; days: number; from: string | null; to: string | null };
  /** what the DISCOM set off for the consumption month (its cap and window moves); added by lib/queries/settlement.ts
   *  loadRealised. Absent or null: every settled unit is counted. */
  setOff?: import('../realised-bill').DiscomSetOff | null;
  /** the OA month's IEX cost from the obligation reports */
  obligation: {
    costRs: number;                              // reports + statements + trade-priced days, before CSS
    reportRs: number;                            // Σ total of the days priced from a report or statement
    reportDays: number;                          // days priced from a report or statement
    uploadedDays: number;                        // of those, days with an uploaded IEX report
    reportKwh: number;                           // traded / cleared kWh on those days
    /** their total, by charge (₹) */
    parts: ObligationParts;
    /** each day priced from an uploaded report or ergOS's statement */
    days: ({ date: string; kwh: number; source: ObligationSource; markets: string | null } & ObligationParts)[];
    /** trade days with neither, priced at their trades' landed cost (no CSS) */
    missing: { date: string; kwh: number; costRs: number }[];
  };
}

const lastDay = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

/** `month`: the open-access month (IEX and solar); `tariffMonth`: the consumption month, whose FPPA applies. The ToD
 *  slots and rates are those of the month the bill is issued, the month after `tariffMonth`. */
export async function loadRealisedInputs(q: Query, plantId: number, month: string, tariffMonth: string): Promise<RealisedInputs> {
  const from = `${month}-01`;
  const today = istToday();
  const end = lastDay(month);
  const to = end > today ? today : end;

  // ToD slots and rates: the bill-issue month's (consumption month + 1), straight from the tariff master; FPPA: the
  // consumption month's. Both months in one query.
  const todMonth = addMonths(tariffMonth, 1);
  type TRow = { m: string; block: number; tod: string | null; base_rate: number | null; fppca_pct: number | null; src_year: number | null; src_month: number | null };
  const both = await q<TRow>(
    `SELECT to_char(k, 'YYYY-MM') AS m, t.block, t.tod, t.base_rate::float8 AS base_rate, t.fppca_pct::float8 AS fppca_pct, t.src_year, t.src_month
       FROM unnest($2::date[]) AS k CROSS JOIN LATERAL app_bill_tariff($1, k) t ORDER BY 1, t.block`,
    [plantId, [`${tariffMonth}-15`, `${todMonth}-15`]]);
  const tariffRows = both.filter((r) => r.m === tariffMonth);
  const todRows = both.filter((r) => r.m === todMonth);
  const src = todRows.find((r) => r.src_year && r.src_month);
  const srcMonth = src ? `${src.src_year}-${String(src.src_month).padStart(2, '0')}` : null;

  // energy, IEX and solar only: the per-day tariff lookups aren't needed (the ToD rates come from tariffRows/todRows)
  const history = await loadHistory(q, plantId, { from, to, preset: null, clamped: false }, { prices: false });
  const s = summarise(history.days);
  const solarUsedKwh = history.days.reduce((a, d) => a + (d.solarUsedKwh || 0), 0);

  const [t] = await q<{ cleared: number | null; mcp: number | null; days: number; first: string | null; last: string | null }>(
    `SELECT sum(t.cleared)::float8 AS cleared,
            (sum(t.cleared * t.mcp) / nullif(sum(t.cleared), 0))::float8 AS mcp,
            count(DISTINCT t.date)::int AS days,
            to_char(min(t.date), 'YYYY-MM-DD') AS first, to_char(max(t.date), 'YYYY-MM-DD') AS last
       FROM ${buyRows('b.plant_id = $1 AND b.date BETWEEN $2::date AND $3::date')} t
      WHERE coalesce(t.cleared, 0) > 0`, [plantId, from, to]);

  const obligation = (await obligationByMonth(q, plantId, from, to)).get(month) ?? emptyObligation();

  // FPPCA % source, in app_bill_tariff's order (migration 008): the plant's own row for the month > a non-zero
  // master FPPCA for its DISCOM and category > the plant's own row from up to 3 months earlier > 0.
  // The app role can't read master_grid_discom_tariff (only app_bill_tariff, SECURITY DEFINER, can), so a non-zero
  // FPPCA that is neither the plant's own row for the month nor its carried earlier row is the master's.
  const [ty, tm] = tariffMonth.split('-').map(Number) as [number, number];
  const [f] = await q<{ own: number | null; earlier: number | null; earlier_ym: string | null; name: string | null; discom: string | null }>(
    `WITH p AS (SELECT state, discom, category_code FROM plant WHERE plant_id = $1)
     SELECT (SELECT s.fppca_charge::float8 FROM state_grid_discom_tariff s
              WHERE s.plant_id = $1 AND s.year = $2 AND s.month = $3 AND s.fppca_charge IS NOT NULL LIMIT 1) AS own,
            e.fppca_charge::float8 AS earlier, e.ym AS earlier_ym,
            (SELECT nullif(trim(concat_ws(' ', p.discom, p.category_code)), '') FROM p) AS name,
            (SELECT p.discom FROM p) AS discom
       FROM (SELECT 1) one
       LEFT JOIN LATERAL (
         SELECT s.fppca_charge, to_char(make_date(s.year, s.month, 1), 'YYYY-MM') AS ym
           FROM state_grid_discom_tariff s
          WHERE s.plant_id = $1 AND s.fppca_charge IS NOT NULL
            AND make_date(s.year, s.month, 1) >= make_date($2, $3, 1) - interval '3 months'
            AND make_date(s.year, s.month, 1) < make_date($2, $3, 1)
          ORDER BY s.year DESC, s.month DESC LIMIT 1) e ON true`, [plantId, ty, tm]);
  const fppaPct = tariffRows.find((r) => r.base_rate != null)?.fppca_pct ?? 0;
  const [stateRow] = await q<{ state: string | null }>('SELECT state FROM plant WHERE plant_id = $1', [plantId]);
  const override = fppaOverride(stateRow?.state ?? null, tariffMonth);
  const fppa: RealisedInputs['fppa'] = override != null ? { pct: override, source: 'override', from: tariffMonth, tariffName: f?.name ?? null, tariffPct: fppaPct }
    : f?.own != null ? { pct: fppaPct, source: 'plant', from: tariffMonth, tariffName: f.name, tariffPct: null }
    : fppaPct !== 0 && (f?.earlier == null || Math.abs(f.earlier - fppaPct) > 1e-9) ? { pct: fppaPct, source: 'master', from: tariffMonth, tariffName: f?.name ?? null, tariffPct: null }
    : f?.earlier != null ? { pct: fppaPct, source: 'plant-earlier', from: f.earlier_ym, tariffName: f.name, tariffPct: null }
    : { pct: fppaPct, source: 'none', from: null, tariffName: f?.name ?? null, tariffPct: null };

  // each block: the consumption month's ToD type and rate; the bill month's FPPA (an FPPA set in the app,
  // lib/settled.ts FPPA_OVERRIDES, replaces the tariff's for every block)
  const fppcaByBlock = new Map(tariffRows.map((r) => [r.block, r.fppca_pct ?? 0]));
  const blocks = todRows.map((r) => ({ block: r.block, tod: r.tod, baseRate: r.base_rate, fppcaPct: override ?? fppcaByBlock.get(r.block) ?? fppaPct }));

  return {
    month,
    tariff: blocks,
    fppa,
    powerFactor: powerFactor(stateRow?.state ?? null, month),
    tariffMonth, todMonth,
    tariffFrom: srcMonth && srcMonth !== todMonth ? srcMonth : null,
    billing: {
      daysWithData: s.daysWithData,
      exchangeCostRs: s.exchangeCostRs, exchangeKwh: s.exchangeKwh, exchangeRate: s.exchangeRate,
      solarKwh: s.solarKwh, solarUsedKwh, solarSurplusKwh: s.solarSurplusKwh,
    },
    obligation,
    trades: { clearedKwh: t?.cleared ?? 0, avgMcp: t?.mcp ?? null, days: t?.days ?? 0, from: t?.first ?? null, to: t?.last ?? null },
  };
}

export type Obligation = RealisedInputs['obligation'];

const emptyParts = (): ObligationParts => ({ energy: 0, ctu: 0, stu: 0, distribution: 0, scheduling: 0, fees: 0, gst: 0, total: 0 });
export const emptyObligation = (): Obligation => ({ costRs: 0, reportRs: 0, reportDays: 0, uploadedDays: 0, reportKwh: 0, parts: emptyParts(), days: [], missing: [] });

/**
 * The IEX cost from the obligation reports for every open-access month from `from` to `to` ('YYYY-MM-DD'), keyed
 * 'YYYY-MM'. Three queries whatever the span, so the Settlement tab can price many bills without loading
 * everything Realised savings needs.
 */
export function obligationByMonth(q: Query, plantId: number, from: string, to: string): Promise<Map<string, Obligation>> {
  return once(q, `ob:${plantId}:${from}:${to}`, () => loadObligation(q, plantId, from, to));
}

async function loadObligation(q: Query, plantId: number, from: string, to: string): Promise<Map<string, Obligation>> {
  // IEX cost by day: the IEX DOR (stored by sync), else the uploaded IEX reports, else ergOS's statement (one per day,
  // the plant's own before a portfolio's, as Savings and Billing pick them), else the trades' landed cost
  const uploads = await tableExists(q, 'iex_obligation_amount');
  const dorTable = await tableExists(q, 'iex_dor_day');
  type DayRow = { d: string; markets: string; kwh: number | null; energy: number; ctu: number; stu: number; distribution: number; scheduling: number; fees: number; gst: number; total: number };
  // One row per delivery day, summed over the markets that day: from the IEX DOR (iex_dor_day, stored by sync/iex_dor.py)
  // or from the uploaded reports (iex_obligation_amount). Table names are constants, never input.
  const dayTotals = (table: 'iex_dor_day' | 'iex_obligation_amount') => q<DayRow>(`
      SELECT to_char(delivery_date, 'YYYY-MM-DD') AS d, string_agg(market, ' + ' ORDER BY market) AS markets,
             (sum(traded_mwh) * 1000)::float8 AS kwh, sum(energy_rs)::float8 AS energy, sum(ctu_rs)::float8 AS ctu,
             sum(stu_rs)::float8 AS stu, sum(distribution_rs)::float8 AS distribution,
             sum(nldc_application_rs + nldc_scheduling_rs + sldc_rs + other_rs)::float8 AS scheduling,
             sum(fees_rs)::float8 AS fees, sum(gst_rs)::float8 AS gst, sum(total_rs)::float8 AS total
        FROM ${table}
       WHERE plant_id = $1 AND delivery_date BETWEEN $2::date AND $3::date
       GROUP BY delivery_date`, [plantId, from, to]);
  const [dorRows, uploadRows, stmts, tradeDays] = await Promise.all([
    dorTable ? dayTotals('iex_dor_day') : Promise.resolve([] as DayRow[]),
    uploads ? dayTotals('iex_obligation_amount') : Promise.resolve([] as DayRow[]),
    q<{ d: string; kwh: number | null; ctu: number; stu: number; distribution: number; scheduling: number; fees: number; igst: number; css: number; total: number }>(`
      SELECT DISTINCT ON (o.trade_date) to_char(o.trade_date, 'YYYY-MM-DD') AS d, o.volume_cleared_kwh::float8 AS kwh,
             coalesce(o.ctu_transmission_charges, 0)::float8 AS ctu, coalesce(o.stu_transmission_charges, 0)::float8 AS stu,
             coalesce(o.distribution_charges, 0)::float8 AS distribution,
             (coalesce(o.nldc_application_fees, 0) + coalesce(o.nldc_scheduling_buy, 0) + coalesce(o.sldc_scheduling_charges, 0))::float8 AS scheduling,
             coalesce(o.fees, 0)::float8 AS fees, coalesce(o.igst, 0)::float8 AS igst, coalesce(o.css, 0)::float8 AS css,
             o.iex_total_cost::float8 AS total
        FROM iex_tod_daily_obligation o
       WHERE ${STATEMENT_OF_PLANT} AND o.trade_date BETWEEN $3::date AND $4::date AND coalesce(o.iex_total_cost, 0) > 0
         -- a statement day with no volume bought nothing from IEX: its charge (e.g. a fixed SLDC line) is not IEX's cost
         AND coalesce(o.volume_cleared_kwh, 0) > 0
       ORDER BY o.trade_date, (o.plant_id IS NULL), o.id DESC`, [plantId, '', from, to]),
    q<{ d: string; kwh: number; landed: number }>(
      `SELECT to_char(b.date, 'YYYY-MM-DD') AS d, sum(coalesce(b.cleared_quantity, b.cleared_quantity_mw * 250))::float8 AS kwh,
              sum(coalesce(b.landed_cost, coalesce(b.cleared_quantity, b.cleared_quantity_mw * 250) * b.landed_cost_rs_per_kwh))::float8 AS landed
         FROM trading_result_block b
        WHERE upper(b.type_) = 'BUY' AND b.plant_id = $1 AND b.date BETWEEN $2::date AND $3::date
          AND coalesce(b.cleared_quantity, b.cleared_quantity_mw * 250, 0) > 0
        GROUP BY 1 ORDER BY 1`, [plantId, from, to]),
  ]);
  // the IEX DOR where it has the day, the uploaded report otherwise
  const fromDor = new Set(dorRows.map((r) => r.d));
  const dors = [...dorRows, ...uploadRows.filter((r) => !fromDor.has(r.d))];
  const fromReports = new Set(dors.map((r) => r.d));
  const days: RealisedInputs['obligation']['days'] = [
    ...dors.map((r) => ({ date: r.d, kwh: r.kwh ?? 0, source: 'report' as const, markets: r.markets, energy: r.energy, ctu: r.ctu, stu: r.stu,
      distribution: r.distribution, scheduling: r.scheduling, fees: r.fees, gst: r.gst, total: r.total })),
    // ergOS leaves its energy column blank on some days: it is the total less the charges
    ...stmts.filter((r) => !fromReports.has(r.d)).map((r) => ({ date: r.d, kwh: r.kwh ?? 0, source: 'statement' as const, markets: null,
      energy: r.total - (r.ctu + r.stu + r.distribution + r.scheduling + r.fees + r.igst), ctu: r.ctu, stu: r.stu,
      distribution: r.distribution, scheduling: r.scheduling, fees: r.fees, gst: r.igst, total: r.total })),
  ].sort((x, y) => x.date.localeCompare(y.date));
  const out = new Map<string, Obligation>();
  const get = (d: string) => {
    const ym = d.slice(0, 7);
    let o = out.get(ym);
    if (!o) { o = emptyObligation(); out.set(ym, o); }
    return o;
  };
  for (const d of days) {
    const o = get(d.date);
    o.days.push(d);
    for (const k of Object.keys(o.parts) as (keyof ObligationParts)[]) o.parts[k] += d[k];
    o.reportDays++;
    if (d.source === 'report') o.uploadedDays++;
    o.reportKwh += d.kwh;
  }
  const reported = new Set(days.map((r) => r.date));
  for (const r of tradeDays) if (!reported.has(r.d)) get(r.d).missing.push({ date: r.d, kwh: r.kwh, costRs: r.landed });
  for (const o of out.values()) {
    o.reportRs = o.parts.total;
    o.costRs = o.parts.total + o.missing.reduce((a, r) => a + r.costRs, 0);
  }
  return out;
}

