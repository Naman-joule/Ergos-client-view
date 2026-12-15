import 'server-only';
import type { Query } from '../db';
import { tableExists } from './exists';
import { loadEnergyAccount } from './upsldc';
import { obligationByMonth } from './realised';
import { addMonths } from '../bill-month';
import { billSavings, type BillHeaderIn, type BillSavings, type BillTodIn, type BlockBuyIn, type DayBuyIn } from '../bill-savings';

// The DISCOM bill as read by sync/bill_reader.py (migration 020), and the realised savings worked out from it
// (lib/bill-savings.ts) with UPSLDC's account, the IEX trades and the obligation reports for the OA month.

export interface ReadingCheck { name: string; ok: boolean; detail: string }

export interface BillReadingRow extends BillHeaderIn {
  consumption_month: string;   // 'YYYY-MM'
  oa_month: string | null;
  kind: 'oa_adjustment' | 'other';
  status: 'read' | 'needs_review' | 'corrected';
  bill_no: string | null;
  bill_date: string | null;    // 'YYYY-MM-DD'
  billable_demand_kva: number | null;
  fixed_rate_per_kva: number | null;
  current_bill_rs: number | null;
  checks: ReadingCheck[];
  notes: string | null;
  model: string | null;
  read_at: string;
  corrected_at: string | null;
}

export interface BillReadingMonth { month: string; status: BillReadingRow['status']; kind: BillReadingRow['kind'] }

export interface DiscomBill {
  months: BillReadingMonth[];
  reading: BillReadingRow;
  tod: BillTodIn[];
  /** null for a bill that isn't an OA adjustment bill */
  savings: BillSavings | null;
  /** UPSLDC had no account for the OA month */
  noUpsldc: boolean;
  /** days of the OA month the obligation reports or ergOS's statements priced, and those priced from trades */
  obligation: { reportDays: number; uploadedDays: number; missingDays: number };
}

const HEADER = `line_loss_pct, power_factor, fppa_pct, ed_pct, rebate_pct, billable_demand_kva, fixed_rate_per_kva,
  energy_rs, fixed_rs, minimum_rs, excess_demand_rs, low_pf_rs, ed_rs, lpsc_rs, current_bill_rs, fppa_rs, arrear_rs,
  rebate_rs, net_payable_rs`;
const HEADER_COLS = HEADER.split(',').map((s) => s.trim());
export const TOD_COLS = ['hours', 'prev_kvah', 'consumption_kvah', 'oa_periphery_kwh', 'available_kwh', 'available_kvah',
  'extra_prev_kvah', 'adjusted_kvah', 'billable_kvah', 'slab_pct', 'rate', 'amount_rs'] as const;
export const HEADER_FIELDS = HEADER_COLS;

const num = (v: unknown) => (v == null ? null : Number(v));

/** Consumption months with a reading, newest first. [] before migration 020. */
export async function billReadingMonths(q: Query, plantId: number): Promise<BillReadingMonth[]> {
  if (!(await tableExists(q, 'electricity_bill_reading'))) return [];
  return q<BillReadingMonth>(
    `SELECT to_char(consumption_month, 'YYYY-MM') AS month, status, kind FROM electricity_bill_reading
      WHERE plant_id = $1 ORDER BY consumption_month DESC`, [plantId]);
}

/** The bill for `month` (a consumption month, 'YYYY-MM'), else the newest OA adjustment bill; null when none is read. */
export async function loadDiscomBill(q: Query, plantId: number, month: string | null): Promise<DiscomBill | null> {
  const months = await billReadingMonths(q, plantId);
  const pick = months.find((m) => m.month === month) ?? months.find((m) => m.kind === 'oa_adjustment') ?? months[0];
  if (!pick) return null;
  const [r] = await q<Record<string, unknown>>(
    `SELECT to_char(consumption_month, 'YYYY-MM') AS consumption_month, to_char(oa_month, 'YYYY-MM') AS oa_month, kind, status,
            bill_no, to_char(bill_date, 'YYYY-MM-DD') AS bill_date, ${HEADER}, checks, raw->>'notes' AS notes, model,
            read_at::text AS read_at, corrected_at::text AS corrected_at
       FROM electricity_bill_reading WHERE plant_id = $1 AND consumption_month = ($2 || '-01')::date`, [plantId, pick.month]);
  if (!r) return null;
  const reading = { ...r } as unknown as BillReadingRow;
  for (const c of HEADER_COLS) (reading as unknown as Record<string, unknown>)[c] = num(r[c]);
  const tod = (await q<Record<string, unknown>>(
    `SELECT tod, ${TOD_COLS.join(', ')} FROM electricity_bill_reading_tod
      WHERE plant_id = $1 AND consumption_month = ($2 || '-01')::date ORDER BY tod`, [plantId, pick.month]))
    .map((t) => ({ tod: Number(t.tod), hours: (t.hours as string | null) ?? null,
      ...Object.fromEntries(TOD_COLS.filter((c) => c !== 'hours').map((c) => [c, num(t[c])])) }) as unknown as BillTodIn);

  const empty = { months, reading, tod, savings: null, noUpsldc: false, obligation: { reportDays: 0, uploadedDays: 0, missingDays: 0 } };
  if (reading.kind !== 'oa_adjustment' || !tod.length) return empty;

  const oaMonth = reading.oa_month ?? addMonths(pick.month, -1);
  const [y, m] = oaMonth.split('-').map(Number) as [number, number];
  const from = `${oaMonth}-01`;
  const to = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  const uploads = await tableExists(q, 'iex_obligation_amount');
  const [upsldc, blocks, days, obligations] = await Promise.all([
    loadEnergyAccount(q, plantId, y, m),
    // each block's purchase, and after the week's CTU loss (no loss published: none taken off)
    q<BlockBuyIn>(
      `SELECT b.block_no AS block, sum(coalesce(b.cleared_quantity, b.cleared_quantity_mw * 250))::float8 AS kwh,
              sum(coalesce(b.cleared_quantity, b.cleared_quantity_mw * 250) * (1 - coalesce(l.loss_pct, 0) / 100))::float8 AS "afterCtuKwh"
         FROM trading_result_block b
         LEFT JOIN ctu_transmission_loss l ON b.date BETWEEN l.from_date AND l.to_date
        WHERE upper(b.type_) = 'BUY' AND b.plant_id = $1 AND b.date BETWEEN $2::date AND $3::date
        GROUP BY b.block_no`, [plantId, from, to]),
    q<DayBuyIn>(
      `SELECT to_char(t.d, 'YYYY-MM-DD') AS date, t.kwh::float8 AS "tradeKwh", o.kwh::float8 AS "reportKwh"
         FROM (SELECT b.date AS d, sum(coalesce(b.cleared_quantity, b.cleared_quantity_mw * 250)) AS kwh
                 FROM trading_result_block b
                WHERE upper(b.type_) = 'BUY' AND b.plant_id = $1 AND b.date BETWEEN $2::date AND $3::date
                GROUP BY b.date
               HAVING sum(coalesce(b.cleared_quantity, b.cleared_quantity_mw * 250)) > 0) t
         LEFT JOIN (${uploads
           ? `SELECT delivery_date AS d, sum(traded_mwh) * 1000 AS kwh FROM iex_obligation_amount
               WHERE plant_id = $1 AND delivery_date BETWEEN $2::date AND $3::date AND traded_mwh IS NOT NULL GROUP BY 1`
           : 'SELECT NULL::date AS d, NULL::numeric AS kwh WHERE false'}) o ON o.d = t.d
        ORDER BY t.d`, [plantId, from, to]),
    obligationByMonth(q, plantId, from, to),
  ]);
  const ob = obligations.get(oaMonth);
  // Without UPSLDC's energy account the open access can't be split into IEX and solar or set against the slots,
  // so there are no savings to show (a total without the open access cost would overstate them).
  if (!upsldc.length) return { ...empty, noUpsldc: true };
  const savings = billSavings({ header: reading, tod, upsldc, blocks, days, iexCostRs: ob?.costRs ?? 0 });
  return { ...empty, savings, noUpsldc: false,
    obligation: { reportDays: ob?.reportDays ?? 0, uploadedDays: ob?.uploadedDays ?? 0, missingDays: ob?.missing.length ?? 0 } };
}
