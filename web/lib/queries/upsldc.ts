import 'server-only';
import type { Query } from '../db';
import { tableExists } from './exists';

/** One ToD time period of UPSLDC's monthly open-access energy account, page 4 (migration 013). MWh. */
export interface EnergyAccountRow {
  time_period: string;
  /** (A) inter-state schedule at CTU-STU periphery, from all sources */
  inter_state_schedule_mwh: number | null;
  /** (B) share of drawee from actual gross injection of intra-state generation, from all sources */
  intra_state_share_mwh: number | null;
  /** (C = A + B) total share of drawee */
  total_share_mwh: number | null;
  /** total share of drawee after accounting for transmission losses */
  total_share_after_losses_mwh: number | null;
  report_version: number | null;
}

/** 'YYYY-MM' of the latest month with a UPSLDC energy account loaded for the plant, or null. */
export async function latestEnergyAccountMonth(q: Query, plantId: number): Promise<string | null> {
  if (!(await tableExists(q, 'upsldc_energy_account'))) return null;
  const rows = await q<{ ym: string | null }>(
    `SELECT max(to_char(make_date(year, month, 1), 'YYYY-MM')) AS ym FROM upsldc_energy_account WHERE plant_id = $1`, [plantId]);
  return rows[0]?.ym ?? null;
}

/** The first month ('YYYY-MM') with a UPSLDC energy account for the plant, or null. */
export async function earliestEnergyAccountMonth(q: Query, plantId: number): Promise<string | null> {
  if (!(await tableExists(q, 'upsldc_energy_account'))) return null;
  const rows = await q<{ ym: string | null }>(
    `SELECT min(to_char(make_date(year, month, 1), 'YYYY-MM')) AS ym FROM upsldc_energy_account WHERE plant_id = $1`, [plantId]);
  return rows[0]?.ym ?? null;
}

/** The plant's UPSLDC energy account rows for one month, in page order; [] when none is loaded (or no table yet). */
export async function loadEnergyAccount(q: Query, plantId: number, year: number, month: number): Promise<EnergyAccountRow[]> {
  if (!(await tableExists(q, 'upsldc_energy_account'))) return [];
  return q<EnergyAccountRow>(`
    SELECT time_period, inter_state_schedule_mwh, intra_state_share_mwh, total_share_mwh, total_share_after_losses_mwh, report_version
    FROM upsldc_energy_account
    WHERE plant_id = $1 AND year = $2 AND month = $3
    ORDER BY row_no`, [plantId, year, month]);
}

/** The first and latest months ('YYYY-MM') with a UPSLDC energy account for the plant, in one query. */
export async function energyAccountSpan(q: Query, plantId: number): Promise<{ first: string | null; latest: string | null }> {
  if (!(await tableExists(q, 'upsldc_energy_account'))) return { first: null, latest: null };
  const [r] = await q<{ first: string | null; latest: string | null }>(
    `SELECT min(to_char(make_date(year, month, 1), 'YYYY-MM')) AS first, max(to_char(make_date(year, month, 1), 'YYYY-MM')) AS latest
       FROM upsldc_energy_account WHERE plant_id = $1`, [plantId]);
  return { first: r?.first ?? null, latest: r?.latest ?? null };
}
