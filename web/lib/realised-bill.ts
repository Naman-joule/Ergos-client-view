import type { EnergyAccountRow } from './queries/upsldc';
import type { RealisedInputs } from './queries/realised';
import { POWER_FACTOR, periodBlocks, realisedSavings, todName, type RealisedSavings, type SavingsPeriodIn } from './settled';
import type { DiscomSetOff } from './oa-buckets';
export type { DiscomSetOff };

const n = (v: number | null) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const sum = (rows: EnergyAccountRow[], k: keyof EnergyAccountRow) => rows.reduce((a, r) => a + n(r[k] as number | null), 0);

/** The ToD energy rate and FPPCA % for a UPSLDC time period, straight from the tariff master for the bill-issue
 *  month, never averaged: the ToD slot the period starts in. When the period runs into another slot (`mixed`,
 *  e.g. 10–19 under the winter slots, normal to 17:00 then peak), the starting slot's rate still prices all of it. */
export function periodTariff(timePeriod: string, inputs: RealisedInputs | null): { todRate: number | null; fppaPct: number; tod: string; mixed: boolean } {
  const byBlock = new Map((inputs?.tariff ?? []).filter((t) => t.baseRate != null).map((t) => [t.block, t]));
  const rows = periodBlocks(timePeriod).map((b) => byBlock.get(b)).filter((t) => t != null);
  if (!rows.length) return { todRate: null, fppaPct: 0, tod: '', mixed: false };
  const first = rows[0]!;
  return { todRate: first.baseRate!, fppaPct: first.fppcaPct, tod: todName(first.tod), mixed: rows.some((t) => Math.abs(t.baseRate! - first.baseRate!) > 1e-9) };
}

/** Realised savings for one bill, exactly as the Savings page's Settlement widget works them out. */
export function billSavings(rows: EnergyAccountRow[], inputs: RealisedInputs | null): RealisedSavings {
  const periods: SavingsPeriodIn[] = rows.map((r) => {
    const t = periodTariff(r.time_period, inputs);
    return { label: r.time_period, total: n(r.total_share_mwh), todRate: t.todRate, fppaPct: t.fppaPct };
  });
  const ob = inputs?.obligation;
  return realisedSavings({
    periods, intra: sum(rows, 'intra_state_share_mwh'), inter: sum(rows, 'inter_state_schedule_mwh'),
    pf: inputs?.powerFactor ?? POWER_FACTOR, iexCostRs: ob ? ob.costRs : inputs?.billing.exchangeCostRs ?? 0,
    setOffGridRs: inputs?.setOff?.gridRs ?? null,
  });
}
