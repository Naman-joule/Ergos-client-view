import 'server-only';
import type { Query } from '../db';
import { buyRows } from './exchange';
import { loadHistory } from './history';
import { summarise } from './billing';
import { istToday } from '../time';
import { fppaOverride, isWinterMonth, toWinterSlots } from '../settled';

// What Realised savings needs for a bill's consumption (open-access) month besides UPSLDC's energy account:
//   - the DISCOM ToD tariff for that month, per 15-minute block (energy rate before duty, FPPCA %), from
//     app_bill_tariff, the same rows the Billing page prices with;
//   - the month's IEX cost, volume and solar from the Billing page's own figures (loadHistory → summarise), so
//     the two pages agree;
//   - the month's IEX trades: cleared volume and volume-weighted market clearing price.

export interface TariffBlock { block: number; tod: string | null; baseRate: number | null; fppcaPct: number }

export interface RealisedInputs {
  month: string;                                 // 'YYYY-MM', the open-access month (IEX, solar)
  tariffMonth: string;                           // 'YYYY-MM', the month whose ToD tariff prices the grid
  tariff: TariffBlock[];                         // empty when the plant has no tariff rows for the month
  /** the month the tariff rows were taken from ('YYYY-MM'), when it isn't `tariffMonth` */
  tariffFrom: string | null;
  /** the tariff was re-laid on the winter ToD slots (September to March) */
  winterSlots: boolean;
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
}

const lastDay = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

/** `month`: the open-access month (IEX and solar); `tariffMonth`: the month whose DISCOM ToD tariff prices the grid. */
export async function loadRealisedInputs(q: Query, plantId: number, month: string, tariffMonth: string): Promise<RealisedInputs> {
  const from = `${month}-01`;
  const today = istToday();
  const end = lastDay(month);
  const to = end > today ? today : end;

  const tariffRows = await q<{ block: number; tod: string | null; base_rate: number | null; fppca_pct: number | null; src_year: number | null; src_month: number | null }>(
    `SELECT block, tod, base_rate::float8 AS base_rate, fppca_pct::float8 AS fppca_pct, src_year, src_month
       FROM app_bill_tariff($1, $2::date) ORDER BY block`, [plantId, `${tariffMonth}-15`]);
  const src = tariffRows.find((r) => r.src_year && r.src_month);
  const srcMonth = src ? `${src.src_year}-${String(src.src_month).padStart(2, '0')}` : null;

  const history = await loadHistory(q, plantId, { from, to, preset: null, clamped: false });
  const s = summarise(history.days);
  const solarUsedKwh = history.days.reduce((a, d) => a + (d.solarUsedKwh || 0), 0);

  const [t] = await q<{ cleared: number | null; mcp: number | null; days: number; first: string | null; last: string | null }>(
    `SELECT sum(t.cleared)::float8 AS cleared,
            (sum(t.cleared * t.mcp) / nullif(sum(t.cleared), 0))::float8 AS mcp,
            count(DISTINCT t.date)::int AS days,
            to_char(min(t.date), 'YYYY-MM-DD') AS first, to_char(max(t.date), 'YYYY-MM-DD') AS last
       FROM ${buyRows('b.plant_id = $1 AND b.date BETWEEN $2::date AND $3::date')} t
      WHERE coalesce(t.cleared, 0) > 0`, [plantId, from, to]);

  // FPPCA % source, in app_bill_tariff's order (migration 008): the plant's own row for the month > a non-zero
  // master FPPCA for its DISCOM and category > the plant's own row from up to 3 months earlier > 0
  const [ty, tm] = tariffMonth.split('-').map(Number) as [number, number];
  const [f] = await q<{ own: number | null; master: number | null; earlier: number | null; earlier_ym: string | null; name: string | null; discom: string | null }>(
    `WITH p AS (SELECT state, discom, category_code FROM plant WHERE plant_id = $1)
     SELECT (SELECT s.fppca_charge::float8 FROM state_grid_discom_tariff s
              WHERE s.plant_id = $1 AND s.year = $2 AND s.month = $3 AND s.fppca_charge IS NOT NULL LIMIT 1) AS own,
            (SELECT m.fppca_charge_inr_per_kwh::float8 FROM master_grid_discom_tariff m, p
              WHERE m.state = p.state AND m.discom = p.discom AND m.category_code IS NOT DISTINCT FROM p.category_code
                AND m.year = $2 AND m.month = $3 AND m.superseded_at IS NULL AND coalesce(m.fppca_charge_inr_per_kwh, 0) <> 0
              LIMIT 1) AS master,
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
  const override = fppaOverride(f?.discom ?? null, tariffMonth);
  const fppa: RealisedInputs['fppa'] = override != null ? { pct: override, source: 'override', from: tariffMonth, tariffName: f?.name ?? null, tariffPct: fppaPct }
    : f?.own != null ? { pct: fppaPct, source: 'plant', from: tariffMonth, tariffName: f.name, tariffPct: null }
    : f?.master != null ? { pct: fppaPct, source: 'master', from: tariffMonth, tariffName: f.name, tariffPct: null }
    : f?.earlier != null ? { pct: fppaPct, source: 'plant-earlier', from: f.earlier_ym, tariffName: f.name, tariffPct: null }
    : { pct: fppaPct, source: 'none', from: null, tariffName: f?.name ?? null, tariffPct: null };

  // an FPPA set in the app (lib/settled.ts FPPA_OVERRIDES) replaces the tariff's for every block of the month
  const blocks = tariffRows.map((r) => ({ block: r.block, tod: r.tod, baseRate: r.base_rate, fppcaPct: override ?? r.fppca_pct ?? 0 }));
  const winterSlots = isWinterMonth(tariffMonth);

  return {
    month,
    tariff: winterSlots ? toWinterSlots(blocks) : blocks,
    winterSlots, fppa,
    tariffMonth,
    tariffFrom: srcMonth && srcMonth !== tariffMonth ? srcMonth : null,
    billing: {
      daysWithData: s.daysWithData,
      exchangeCostRs: s.exchangeCostRs, exchangeKwh: s.exchangeKwh, exchangeRate: s.exchangeRate,
      solarKwh: s.solarKwh, solarUsedKwh, solarSurplusKwh: s.solarSurplusKwh,
    },
    trades: { clearedKwh: t?.cleared ?? 0, avgMcp: t?.mcp ?? null, days: t?.days ?? 0, from: t?.first ?? null, to: t?.last ?? null },
  };
}
