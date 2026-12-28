import 'server-only';
import { jwtVerify } from 'jose/jwt/verify';
import type { Query } from './db';
import type { PlantRow } from './queries/scope';
import { loadEnergyAccount } from './queries/upsldc';
import { loadRealised as loadRealisedInputs } from './queries/settlement';
import { loadBillMonth } from './queries/savings';
import { billSavings } from './realised-bill';
import { addMonths, billFor } from './bill-month';

/**
 * Savings per plant and bill month for Ask Ergos, worked out by the same code as the Savings page, so the numbers
 * match it exactly:
 *   realised  (a UPSLDC energy account is loaded for the month): lib/realised-bill.ts billSavings, as the Realised tab
 *   projected (no account yet): ergOS's daily statements re-priced at the bill month's tariff, as the Projected tab
 * Ask Ergos (nl_service) calls POST /api/internal/nl/bill-savings with a 60-second token it signs with
 * NL_SERVICE_SECRET (iss nl_service, aud ergos-web). The route runs as that user, so RLS decides what is visible.
 */

export const MAX_PLANT_MONTHS = 48;
const YM = /^\d{4}-(0[1-9]|1[0-2])$/;

export interface ServiceClaims { userId: number; plants: number[] }

/** Verify the service's token. Null when it isn't valid (or the secret isn't configured). */
export async function verifyServiceToken(header: string | null): Promise<ServiceClaims | null> {
  const s = process.env.NL_SERVICE_SECRET;
  const token = header?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!s || s.length < 32 || !token) return null;
  try {
    const { payload } = await jwtVerify(token, new TextEncoder().encode(s), {
      algorithms: ['HS256'], issuer: 'nl_service', audience: 'ergos-web', requiredClaims: ['exp', 'iat', 'sub'],
    });
    if (payload.exp! - payload.iat! > 120) return null;
    const userId = Number(payload.sub);
    const plants = Array.isArray(payload.plants) ? payload.plants.map(Number).filter(Number.isInteger) : [];
    return Number.isInteger(userId) && userId > 0 ? { userId, plants } : null;
  } catch {
    return null;
  }
}

export interface BillSavingsRequest { plants: string[] | null; from: string; to: string }

/** The request body, or a reason it is invalid. Months are as the Savings page names them (?bill=), 'YYYY-MM'. */
export function parseRequest(body: unknown): BillSavingsRequest | string {
  const b = (body ?? {}) as Record<string, unknown>;
  const { from, to } = b;
  if (typeof from !== 'string' || typeof to !== 'string' || !YM.test(from) || !YM.test(to)) return 'from and to must be YYYY-MM';
  if (from > to) return 'from is after to';
  let plants: string[] | null = null;
  if (b.plants != null) {
    if (!Array.isArray(b.plants) || !b.plants.every((p) => typeof p === 'string')) return 'plants must be a list of names';
    plants = b.plants.length ? (b.plants as string[]) : null;
  }
  return { plants, from, to };
}

/** 'YYYY-MM' months from..to inclusive. */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let m = from; m <= to && out.length < 1000; m = addMonths(m, 1)) out.push(m);
  return out;
}

/** The visible plants the request names (case and spacing ignored), within the token's scope; and the names not found. */
export function pickPlants(visible: PlantRow[], scope: number[], names: string[] | null): { plants: PlantRow[]; unknown: string[] } {
  const inScope = scope.length ? visible.filter((p) => scope.includes(p.plant_id)) : visible;
  if (!names) return { plants: inScope, unknown: [] };
  const key = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
  const byName = new Map(inScope.map((p) => [key(p.name ?? ''), p]));
  const plants: PlantRow[] = [], unknown: string[] = [];
  for (const n of names) {
    const p = byName.get(key(n));
    if (!p) unknown.push(n);
    else if (!plants.includes(p)) plants.push(p);
  }
  return { plants, unknown };
}

export interface BillSavingsRow {
  plant_name: string;
  // The Savings page's three months for one bill (its MonthChain): e.g. OA September → month October → issued November.
  month: string;               // 'YYYY-MM-01': the month the Savings page shows it under (?bill=), the consumption month
  oa_month: string;            // 'YYYY-MM-01': the open-access month: IEX bought, solar generated (month − 1)
  bill_issued_month: string;   // 'YYYY-MM-01': the month the DISCOM bill is issued (month + 1)
  basis: 'realised' | 'projected';
  partial: boolean;            // projected only: the OA month isn't over yet
  savings_rs: number | null;
  percent_below_grid: number | null;
  grid_cost_rs: number | null;
  grid_energy_rs: number | null;
  fppa_rs: number | null;
  electricity_duty_rs: number | null;
  iex_cost_rs: number | null;
  css_rs: number | null;
  iex_total_rs: number | null;
  solar_cost_rs: number | null;
  solar_kwh: number | null;
  settled_kwh: number | null;
}

const r2 = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);

/** One row per plant and Savings-page month (`months`, 'YYYY-MM', as ?bill= on the page) that has savings data;
 *  months with neither a UPSLDC account nor ergOS statements for their OA month are left out. */
export async function loadBillSavingsRows(q: Query, plants: PlantRow[], months: string[], today: string): Promise<BillSavingsRow[]> {
  const out: BillSavingsRow[] = [];
  const current = today.slice(0, 7);
  for (const plant of plants) {
    for (const bill of months) {
      const oa = addMonths(bill, -1);
      if (oa > current) continue;                           // nothing bought yet
      const [y, m] = oa.split('-').map(Number) as [number, number];
      const base = { plant_name: plant.name ?? `plant ${plant.plant_id}`, month: `${bill}-01`, oa_month: `${oa}-01`,
                     bill_issued_month: `${addMonths(bill, 1)}-01` };
      // as the page: Realised for ?bill=M reads UPSLDC's account for M − 1 and prices it with loadRealisedInputs(M − 1, M)
      const account = await loadEnergyAccount(q, plant.plant_id, y, m);
      if (account.length) {
        const inputs = await loadRealisedInputs(q, plant.plant_id, oa, bill);
        const sv = billSavings(account, inputs);
        out.push({
          ...base, basis: 'realised', partial: false,
          savings_rs: r2(sv.savingsRs),
          percent_below_grid: sv.finalGridCostRs && sv.savingsRs != null ? r2((sv.savingsRs / sv.finalGridCostRs) * 100) : null,
          grid_cost_rs: r2(sv.finalGridCostRs), grid_energy_rs: r2(sv.gridCostRs), fppa_rs: r2(sv.fppaCostRs), electricity_duty_rs: r2(sv.edCostRs),
          iex_cost_rs: r2(sv.iexCostRs), css_rs: r2(sv.cssRs), iex_total_rs: r2(sv.iexTotalRs),
          solar_cost_rs: r2(sv.solarCostRs), solar_kwh: r2(sv.solarKwh), settled_kwh: r2(sv.settled * 1000),
        });
        continue;
      }
      const data = await loadBillMonth(q, plant.plant_id, plant.name ?? '', billFor('projected', bill, today), null);
      if (!data.rows.length) continue;
      const t = data.totals;
      const lost = t.losses.ctuKwh + t.losses.stuKwh + t.losses.distKwh;
      out.push({
        ...base, basis: 'projected', partial: oa === current,
        savings_rs: r2(t.savings), percent_below_grid: t.percentBelow != null ? r2(t.percentBelow * 100) : null,
        grid_cost_rs: r2(t.gridCost), grid_energy_rs: null, fppa_rs: null, electricity_duty_rs: null,
        iex_cost_rs: r2(t.iexCost), css_rs: null, iex_total_rs: r2(t.iexCost),
        solar_cost_rs: null, solar_kwh: null,
        settled_kwh: r2(t.losses.days ? t.losses.clearedKwh - lost : t.volumeKwh),
      });
    }
  }
  return out;
}
