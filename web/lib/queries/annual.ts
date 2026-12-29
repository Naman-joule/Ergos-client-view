import 'server-only';
import type { Query } from '../db';
import { annualBill, fyMonths, fyOf, yearsOf, type AnnualBill, type Fy } from '../annual';
import { billReadingMonths, loadDiscomBill } from './bill-reading';

// The annual summary's data: the plant's read bills in a financial year, each loaded as Savings & bill loads it.

/** Financial years with at least one read bill, newest first, and the one holding the latest read bill. */
export async function annualYears(q: Query, plantId: number): Promise<{ years: Fy[]; latest: Fy | null }> {
  const read = await billReadingMonths(q, plantId);
  return { years: yearsOf(read.map((r) => r.month)), latest: read[0] ? fyOf(read[0].month) : null };
}

/**
 * The read bills of `fy`, oldest first. One after another: each loads its OA month's UPSLDC account and trades,
 * as twelve visits to Savings & bill would.
 */
export async function loadAnnual(q: Query, plantId: number, fy: Fy): Promise<AnnualBill[]> {
  const months = new Set(fyMonths(fy));
  const read = (await billReadingMonths(q, plantId)).filter((r) => months.has(r.month)).map((r) => r.month).sort();
  const out: AnnualBill[] = [];
  for (const m of read) {
    const d = await loadDiscomBill(q, plantId, m);
    // loadDiscomBill falls back to another month when it can't load this one: take only this month's read bill
    if (!d || d.basis !== 'bill' || d.reading.consumption_month !== m) continue;
    out.push(annualBill(d));
  }
  return out;
}
