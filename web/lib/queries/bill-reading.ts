import 'server-only';
import type { Query } from '../db';
import { tableExists } from './exists';
import { loadEnergyAccount, type EnergyAccountRow } from './upsldc';
import { obligationByMonth } from './realised';
import { billTodHours, billWindows, meterByBlock, plantState, tariffSlotsFor } from './settlement';
import { addMonths } from '../bill-month';
import { buildEstimatedBillInputs, estimateAheadDays, estimateMeterRange, type EstimateAssumptions } from '../bill-estimate';
import { isWinterBill } from '../oa-buckets';
import { projectedDemand } from '../oa-timeline';
import { istToday } from '../time';
import { WHEELING_LOSS, powerFactor } from '../settled';
import { billSavings, type BillHeaderIn, type BillSavings, type BillTodIn, type BlockBuyIn, type DayBuyIn } from '../bill-savings';

// The DISCOM bill as read by sync/bill_reader.py (migration 020), and the realised savings worked out from it
// (lib/bill-savings.ts) with UPSLDC's account, the IEX trades and the obligation reports for the OA month.
// For unbilled months (e.g. November and December), loadDiscomBill builds an estimated bill from metered
// (or projected) demand, app_bill_tariff, UPSLDC's account, and defaults from the latest read bill.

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
  figures: BillFigure[];
  notes: string | null;
  model: string | null;
  read_at: string;
  corrected_at: string | null;
}

export interface BillReadingMonth {
  month: string;
  status: BillReadingRow['status'] | 'estimated';
  kind: BillReadingRow['kind'];
  basis: 'bill' | 'estimate';
}

export interface EstimateMeta {
  partial: boolean;
  meterDays: number;
  projectedDays: number;
  assumptions: EstimateAssumptions;
}

/** A figure printed on the bill: its key, the file and page it is on, and its box as fractions of the page. */
export interface BillFigure { key: string; file: string; page: number; x: number; y: number; w: number; h: number }
/** One rendered page of a bill file (electricity_bill_page); the image comes from /api/electricity-bills/page. */
export interface BillPage { bill_id: number; page: number; width: number; height: number }

export interface BillFile {
  id: number;
  month: string;
  seq: number;
  original_name: string;
  content_type: 'application/pdf' | 'image/jpeg' | 'image/png';
  size_bytes: number;
  uploaded: string;
}

export interface DiscomBill {
  months: BillReadingMonth[];
  basis: 'bill' | 'estimate';
  estimate: EstimateMeta | null;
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
const lastDay = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

/** Consumption months with a reading, newest first. [] before migration 020. */
export async function billReadingMonths(q: Query, plantId: number): Promise<BillReadingMonth[]> {
  if (!(await tableExists(q, 'electricity_bill_reading'))) return [];
  const rows = await q<{ month: string; status: BillReadingRow['status']; kind: BillReadingRow['kind'] }>(
    `SELECT to_char(consumption_month, 'YYYY-MM') AS month, status, kind FROM electricity_bill_reading
      WHERE plant_id = $1 ORDER BY consumption_month DESC`, [plantId]);
  return rows.map((r) => ({ ...r, basis: 'bill' as const }));
}

/**
 * All consumption months available on the Billing page: read DISCOM bills plus unbilled months
 * up to the current month that have a UPSLDC account for their OA month (or recent meter data).
 */
async function availableBillMonths(q: Query, plantId: number): Promise<BillReadingMonth[]> {
  const read = await billReadingMonths(q, plantId);
  const current = istToday().slice(0, 7);
  const byMonth = new Map<string, BillReadingMonth>(read.map((r) => [r.month, r]));

  const hasUpsldc = await tableExists(q, 'upsldc_energy_account');
  if (hasUpsldc) {
    const oaRows = await q<{ ym: string }>(
      `SELECT DISTINCT to_char(make_date(year, month, 1), 'YYYY-MM') AS ym
         FROM upsldc_energy_account WHERE plant_id = $1 ORDER BY 1 DESC`, [plantId]);
    for (const r of oaRows) {
      const m = addMonths(r.ym, 1);
      if (m <= current && !byMonth.has(m)) {
        byMonth.set(m, { month: m, status: 'estimated', kind: 'oa_adjustment', basis: 'estimate' });
      }
    }
  }

  // Also cover the current month and the month before if meter data exists without UPSLDC yet
  const latestRead = read[0]?.month ?? null;
  const recentFloor = addMonths(current, -2);
  const meterRows = await q<{ ym: string }>(
    `SELECT DISTINCT to_char(date, 'YYYY-MM') AS ym
       FROM plant_processed_meter_data
      WHERE plant_id = $1 AND date >= ($2 || '-01')::date AND date <= current_date
      ORDER BY 1 DESC`, [plantId, latestRead && latestRead > recentFloor ? latestRead : recentFloor]);
  for (const r of meterRows) {
    if (r.ym <= current && !byMonth.has(r.ym)) {
      byMonth.set(r.ym, { month: r.ym, status: 'estimated', kind: 'oa_adjustment', basis: 'estimate' });
    }
  }

  return [...byMonth.values()].sort((a, b) => b.month.localeCompare(a.month));
}

/** Uploaded DISCOM bill files for `plantId` and `month` ('YYYY-MM'; latest uploaded month if null). */
export async function loadBillFiles(q: Query, plantId: number, month: string | null): Promise<{ month: string | null; files: BillFile[] }> {
  if (!(await tableExists(q, 'electricity_bill'))) return { month: null, files: [] };
  let target = month;
  if (!target) {
    const [latest] = await q<{ month: string }>(
      `SELECT to_char(bill_month, 'YYYY-MM') AS month FROM electricity_bill
        WHERE plant_id = $1 ORDER BY bill_month DESC LIMIT 1`, [plantId]);
    target = latest?.month ?? null;
  }
  if (!target) return { month: null, files: [] };
  const files = await q<BillFile>(
    `SELECT id::int AS id, to_char(bill_month, 'YYYY-MM') AS month, seq, original_name, content_type, size_bytes,
            to_char(uploaded_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY') AS uploaded
       FROM electricity_bill
      WHERE plant_id = $1 AND bill_month = ($2 || '-01')::date
      ORDER BY seq, id`, [plantId, target]);
  return { month: target, files };
}

/** The rendered pages of the given bill files, in order (none when the pages were never rendered). */
export async function loadBillPages(q: Query, billIds: number[]): Promise<BillPage[]> {
  if (!billIds.length || !(await tableExists(q, 'electricity_bill_page'))) return [];
  return q<BillPage>(
    `SELECT bill_id::int AS bill_id, page::int AS page, width::int AS width, height::int AS height
       FROM electricity_bill_page WHERE bill_id = ANY($1::int[]) ORDER BY bill_id, page`, [billIds]);
}

/**
 * A month's bill as the DISCOM billed it, ₹: gridRs is the grid energy at the ToD rates (the sum of the slots' grid ₹),
 * billRs is the DISCOM bill total (energy with fixed, FPPA and ED), iexRs the power exchange (CSS included), solarRs the solar cost.
 */
export interface BilledMonth { month: string; gridRs: number; billRs: number; iexRs: number; solarRs: number }

/**
 * The read bills among `months` (consumption months, 'YYYY-MM'), by month: the DISCOM bill's total, the power
 * exchange and solar costs. A bill with no savings worked out (not an OA adjustment, or no UPSLDC account) is left out.
 */
export async function billedMonths(q: Query, plantId: number, months: string[]): Promise<Map<string, BilledMonth>> {
  const read = new Set((await billReadingMonths(q, plantId)).map((m) => m.month));
  const wanted = months.filter((m) => read.has(m));
  const bills = await Promise.all(wanted.map((m) => loadDiscomBill(q, plantId, m)));
  const out = new Map<string, BilledMonth>();
  bills.forEach((b, i) => {
    const s = b?.savings;
    if (s) out.set(wanted[i]!, { month: wanted[i]!, gridRs: s.slots.reduce((a, x) => a + x.gridRs, 0), billRs: s.actual.totalRs,
      iexRs: s.iex.totalRs, solarRs: s.solar.costRs });
  });
  return out;
}

async function loadOaSideInputs(q: Query, plantId: number, oaMonth: string) {
  const [y, m] = oaMonth.split('-').map(Number) as [number, number];
  const from = `${oaMonth}-01`;
  const to = lastDay(oaMonth);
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
  return { upsldc, blocks, days, ob };
}

async function loadReadHeaderAndTod(q: Query, plantId: number, month: string): Promise<{ reading: BillReadingRow; tod: BillTodIn[] } | null> {
  const [r] = await q<Record<string, unknown>>(
    `SELECT to_char(consumption_month, 'YYYY-MM') AS consumption_month, to_char(oa_month, 'YYYY-MM-DD') AS oa_month_full,
            to_char(oa_month, 'YYYY-MM') AS oa_month, kind, status,
            bill_no, to_char(bill_date, 'YYYY-MM-DD') AS bill_date, ${HEADER}, checks, raw->'figures' AS figures, raw->>'notes' AS notes, model,
            read_at::text AS read_at, corrected_at::text AS corrected_at
       FROM electricity_bill_reading WHERE plant_id = $1 AND consumption_month = ($2 || '-01')::date`, [plantId, month]);
  if (!r) return null;
  const reading = { ...r } as unknown as BillReadingRow;
  reading.figures = Array.isArray(r.figures) ? (r.figures as BillFigure[]) : [];
  for (const c of HEADER_COLS) (reading as unknown as Record<string, unknown>)[c] = num(r[c]);
  const tod = (await q<Record<string, unknown>>(
    `SELECT tod, ${TOD_COLS.join(', ')} FROM electricity_bill_reading_tod
      WHERE plant_id = $1 AND consumption_month = ($2 || '-01')::date ORDER BY tod`, [plantId, month]))
    .map((t) => ({ tod: Number(t.tod), hours: (t.hours as string | null) ?? null,
      ...Object.fromEntries(TOD_COLS.filter((c) => c !== 'hours').map((c) => [c, num(t[c])])) }) as unknown as BillTodIn);
  return { reading, tod };
}

/** The bill for `month` (a consumption month, 'YYYY-MM'), else the newest OA adjustment bill; null when none exists. */
export async function loadDiscomBill(q: Query, plantId: number, month: string | null): Promise<DiscomBill | null> {
  const months = await availableBillMonths(q, plantId);
  const pick = months.find((m) => m.month === month)
    ?? months.find((m) => m.basis === 'bill' && m.kind === 'oa_adjustment')
    ?? months.find((m) => m.basis === 'bill')
    ?? months[0];
  if (!pick) return null;

  if (pick.basis === 'bill') {
    const read = await loadReadHeaderAndTod(q, plantId, pick.month);
    if (!read) return null;
    const state = await plantState(q, plantId);
    const up = /uttar pradesh/i.test(state ?? '');
    // A read bill that doesn't print the line loss or power factor takes the plant's usual figure, as the estimate does:
    // Uttar Pradesh plants run at a 3% line loss; the power factor is the state's for the month (lib/settled.ts)
    const { reading: printed } = read;
    const reading = {
      ...printed,
      line_loss_pct: printed.line_loss_pct ?? (up ? WHEELING_LOSS * 100 : null),
      power_factor: printed.power_factor ?? powerFactor(state, addMonths(pick.month, -1)),
    };
    const tod = reading.kind === 'oa_adjustment' ? await billTodHours(q, plantId, pick.month, read.tod, up) : read.tod;
    const empty: DiscomBill = {
      months, basis: 'bill', estimate: null, reading, tod,
      savings: null, noUpsldc: false, obligation: { reportDays: 0, uploadedDays: 0, missingDays: 0 },
    };
    if (reading.kind !== 'oa_adjustment' || !tod.length) return empty;

    const oaMonth = reading.oa_month ?? addMonths(pick.month, -1);
    const { upsldc, blocks, days, ob } = await loadOaSideInputs(q, plantId, oaMonth);
    if (!upsldc.length) return { ...empty, noUpsldc: true };
    const savings = billSavings({ header: reading, tod, upsldc, blocks, days, iexCostRs: ob?.costRs ?? 0 });
    return {
      ...empty, savings, noUpsldc: false,
      obligation: { reportDays: ob?.reportDays ?? 0, uploadedDays: ob?.uploadedDays ?? 0, missingDays: ob?.missing.length ?? 0 },
    };
  }

  return loadEstimatedDiscomBill(q, plantId, pick.month, months);
}

async function loadEstimatedDiscomBill(
  q: Query,
  plantId: number,
  consumptionMonth: string,
  months: BillReadingMonth[],
): Promise<DiscomBill> {
  const oaMonth = addMonths(consumptionMonth, -1);
  const issueMonth = addMonths(consumptionMonth, 1);
  const today = istToday();
  const { from, to, partial } = estimateMeterRange(consumptionMonth, today);

  // Pick a prior read OA bill (same season first, else newest read OA bill) for header/rate defaults
  const readMonths = months.filter((m) => m.basis === 'bill' && m.kind === 'oa_adjustment');
  const priorMonth = (
    readMonths.find((m) => isWinterBill(m.month) === isWinterBill(consumptionMonth))
    ?? readMonths[0]
  )?.month ?? null;

  const [{ upsldc, blocks, days, ob }, state, tariffs, meter, prior] = await Promise.all([
    loadOaSideInputs(q, plantId, oaMonth),
    plantState(q, plantId),
    tariffSlotsFor(q, plantId, [issueMonth]),
    meterByBlock(q, plantId, from, to),
    priorMonth ? loadReadHeaderAndTod(q, plantId, priorMonth) : Promise.resolve(null),
  ]);

  // If the current month has no completed days before today (e.g. onboarded today or 1st of month), include today
  let mm = meter.get(consumptionMonth);
  if ((!mm || mm.withData === 0) && partial && to < today) {
    mm = (await meterByBlock(q, plantId, from, today)).get(consumptionMonth);
  }

  const win = (await billWindows(q, plantId, [{
    month: consumptionMonth,
    oaPeriods: upsldc.map((r: EnergyAccountRow) => r.time_period),
  }])).get(consumptionMonth)!;

  const metered = mm?.demandByBlock ?? new Array<number>(96).fill(0);
  const meterDays = mm?.withData ?? 0;
  const projectedDays = estimateAheadDays(consumptionMonth, meterDays);
  const demandByBlock = projectedDemand(metered, mm ?? null, projectedDays);

  const tariff = tariffs.get(issueMonth)?.tariff ?? [];
  const { header, tod, assumptions } = buildEstimatedBillInputs({
    month: consumptionMonth,
    oaMonth,
    issueMonth,
    state,
    windows: win.windows,
    demandByBlock,
    tariff,
    upsldc,
    priorHeader: prior?.reading ?? null,
    priorTod: prior?.tod ?? [],
  });

  const reading: BillReadingRow = {
    ...header,
    consumption_month: consumptionMonth,
    oa_month: oaMonth,
    kind: 'oa_adjustment',
    status: 'read',
    bill_no: null,
    bill_date: null,
    billable_demand_kva: prior?.reading.billable_demand_kva ?? null,
    fixed_rate_per_kva: prior?.reading.fixed_rate_per_kva ?? null,
    current_bill_rs: null,
    checks: [], figures: [],
    notes: null,
    model: null,
    read_at: '',
    corrected_at: null,
  };

  const base: DiscomBill = {
    months,
    basis: 'estimate',
    estimate: { partial, meterDays, projectedDays, assumptions },
    reading,
    tod,
    savings: null,
    noUpsldc: false,
    obligation: { reportDays: ob?.reportDays ?? 0, uploadedDays: ob?.uploadedDays ?? 0, missingDays: ob?.missing.length ?? 0 },
  };

  if (!upsldc.length) return { ...base, noUpsldc: true };
  if (meterDays === 0) return base;
  const savings = billSavings({ header, tod, upsldc, blocks, days, iexCostRs: ob?.costRs ?? 0 });
  return { ...base, savings };
}
