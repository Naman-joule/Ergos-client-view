// IEX's Daily Obligation Report (DOR) API: the requests and what each day's report holds. Shared by the billing page's
// month report (/api/iex-obligation) and IEX billing's combined PDF. Server only: the IEX login and token are read from the
// server's environment (IEX_DOR_LOGIN_USER_ID, IEX_DOR_BEARER_TOKEN, optional IEX_DOR_COOKIE) and never reach a browser.
import 'server-only';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** IEX's date format: 01-Sep-2026 */
export const iexDate = (y: number, m: number, d: number) => `${String(d).padStart(2, '0')}-${MON[m - 1]}-${y}`;
/** '2026-09-01' → '01-Sep-2026' */
export const iexDay = (iso: string) => { const [y, m, d] = iso.split('-').map(Number); return iexDate(y!, m!, d!); };
export const monthName = (m: number) => MON[m - 1]!;
/** A 15-minute block is a quarter of an hour: MW × 0.25 = MWh */
const BLOCK_H = 0.25;

/**
 * The IEX markets the portfolio trades in, by IEX's Market code: 1 = DAM (day-ahead), 5 = RTM (real-time),
 * 6 = GDAM (green day-ahead). Code 7 is valid but has no data for these portfolios in the last year, so it is left out.
 */
export const MARKETS: { code: number; name: string }[] = [
  { code: 1, name: 'DAM' },
  { code: 5, name: 'RTM' },
  { code: 6, name: 'GDAM' },
];
export const marketCode = (name: string) => MARKETS.find((m) => m.name === name)?.code ?? null;

/** IEX's charge and GST keys, with the labels the report prints them under */
const CHARGE_LABELS: [string, string][] = [
  ['NLDCApplicationFees', 'NLDC Application Fees'],
  ['CTUTransmissionCharges', 'CTU Transmission Charges'],
  ['NLDCSchedulingOperatingChargesBuy', 'NLDC Scheduling & Operating Charges - Buy'],
  ['NLDCSchedulingOperatingChargesSell', 'NLDC Scheduling & Operating Charges - Sell'],
  ['STUTransmissionCharges', 'STU Transmission Charges'],
  ['DistributionCharges', 'Distribution Charges'],
  ['AnyOtherCharges', 'Any other Charges'],
  ['SLDCSchedulingandOperatingCharges', 'SLDC Scheduling and Operating Charges'],
  ['ALDCSchedulingandOperatingCharges', 'ALDC Scheduling and Operating Charges'],
];
const GST_LABELS: [string, string][] = [['IGST', 'IGST'], ['SGST', 'SGST'], ['CGST', 'CGST'], ['UTGST', 'UTGST']];

export interface Signatory { Name?: string; Designation?: string }

export interface DorDay {
  DeliveryDate: string;
  Market?: string;
  EntityId?: string;
  EntityName?: string;
  PortfolioId?: string;
  PortfolioName?: string;
  Category?: {
    FundsPayinPayout?: number;
    Charges?: Record<string, number>;
    Fees?: number;
    GSTDetails?: Record<string, number>;
    Total?: number;
  };
  Remarks?: Record<string, string>;
  DailyTradeReport?: {
    TradeDetails?: { Period: string; QtyInMW: number; RateMWh: number; AmountIn: number }[];
    TotalAmountIn?: number;
  };
  // GDAM reports its purchases and sales separately; the sales are split by source
  DailyTradePurchaseReport?: { TradePurchaseDetails?: { Period: string; QtyInMW: number; RateMWh: number; AmountIn: number }[] };
  DailyTradeSellReport?: {
    TradeSellDetails?: {
      Period: string; HydroQtyMW?: number; WindQtyMW?: number; DREQtyMW?: number; OtherREQtyMW?: number;
      RateMWh: number; AmountIn: number;
    }[];
  };
}

export interface DorBody {
  ResponseStatus?: { Code?: string; Message?: string };
  ResponseBody?: { DOR?: DorDay[]; AuthorisedSignatory?: Signatory };
}

export interface ReportDay {
  date: string;
  market: string;
  entityId: string | null;
  entityName: string | null;
  portfolioId: string | null;
  portfolioName: string | null;
  buyMwh: number;
  sellMwh: number;
  fundsPayinPayout: number;
  charges: { label: string; value: number }[];
  fees: number;
  gst: { label: string; value: number }[];
  total: number;
  remarks: string[];
  blocks: { period: string; qtyMw: number; rate: number; amount: number }[];
}

export const iexConfigured = () => Boolean(process.env.IEX_DOR_LOGIN_USER_ID && process.env.IEX_DOR_BEARER_TOKEN);

// IEX's API gives only JSON and EXCEL (ReportType=PDF is refused with CNSAPI-507, checked on 22 Dec 2026), so a day's report
// for a PDF is printed from the JSON (pdf/day.ts).
function request(portfolioId: string, market: number, from: string, to: string, reportType: 'JSON', timeoutMs = 30_000) {
  const login = process.env.IEX_DOR_LOGIN_USER_ID, token = process.env.IEX_DOR_BEARER_TOKEN;
  if (!login || !token) throw new Error('The IEX obligation report is not configured on the server.');
  const params = new URLSearchParams({ FromDate: from, ToDate: to, PortfolioId: portfolioId, ReportType: reportType, Market: String(market), WithISTS: '0' });
  const headers: Record<string, string> = { LoginUserId: login, Authorization: `Bearer ${token}` };
  if (process.env.IEX_DOR_COOKIE) headers.Cookie = process.env.IEX_DOR_COOKIE;
  return fetch(`https://energx.iexindia.com/cns/api/idamrtm/v1/dor?${params}`, { headers, signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' })
    .catch(() => { throw new Error('IEX did not answer. Try again in a few minutes.'); });
}

/**
 * One IEX request for one market over a range (IEX allows at most 90 days a request).
 * "No data found" is an empty range for that market, not an error.
 */
export async function fetchMarket(portfolioId: string, market: number, from: string, to: string): Promise<DorBody> {
  const res = await request(portfolioId, market, from, to, 'JSON');
  if (!res.ok) throw new Error(`IEX returned ${res.status} for the obligation report.`);
  const body = (await res.json().catch(() => null)) as DorBody | null;
  if (!body) throw new Error('IEX sent a report in a form ergOS does not read.');
  const code = body.ResponseStatus?.Code;
  if (code && code !== 'CNSAPI-200') throw new Error(`IEX: ${body.ResponseStatus?.Message ?? 'the obligation report failed'}.`);
  // A range with no trades in this market comes back as a success with no body
  return { ...body, ResponseBody: body.ResponseBody ?? { DOR: [] } };
}

/** One day's report in one market, as JSON: null if IEX has no report for it. */
export async function fetchDay(portfolioId: string, market: number, marketName: string, isoDate: string): Promise<{ day: ReportDay; signatory: Signatory | null } | null> {
  const day = iexDay(isoDate);
  const body = await fetchMarket(portfolioId, market, day, day);
  const d = (body.ResponseBody?.DOR ?? []).find((x) => x.DeliveryDate === day) ?? body.ResponseBody?.DOR?.[0];
  return d ? { day: parseDay(d, marketName), signatory: body.ResponseBody?.AuthorisedSignatory ?? null } : null;
}

/** One IEX day as the report prints it. */
export function parseDay(d: DorDay, marketName: string): ReportDay {
  const cat = d.Category ?? {};
  const { buy, sell } = tradeVolumes(d);
  const funds = cat.FundsPayinPayout ?? d.DailyTradeReport?.TotalAmountIn ?? 0;
  return {
    date: d.DeliveryDate,
    market: d.Market ?? marketName,
    entityId: d.EntityId ?? null,
    entityName: d.EntityName ?? null,
    portfolioId: d.PortfolioId ?? null,
    portfolioName: d.PortfolioName ?? null,
    buyMwh: round4(buy),
    sellMwh: round4(sell),
    fundsPayinPayout: round2(funds),
    charges: pairs(cat.Charges, CHARGE_LABELS),
    fees: round2(cat.Fees ?? 0),
    gst: pairs(cat.GSTDetails, GST_LABELS),
    total: round2(cat.Total ?? funds),
    remarks: remarksOf(d.Remarks),
    blocks: tradeBlocks(d).map((b) => ({ period: b.period, qtyMw: b.qtyMw, rate: b.rate, amount: round2(b.amount) })),
  };
}

/** Bought and sold MWh for a day. RTM and DAM come as one list with signed quantities (sale negative); GDAM as a purchase report and a sale report, the sale split by source. A 15-minute block's MW x 0.25 = MWh. */
export function tradeVolumes(d: DorDay): { buy: number; sell: number } {
  let buy = 0;
  let sell = 0;
  for (const b of d.DailyTradeReport?.TradeDetails ?? []) {
    if (b.QtyInMW > 0) buy += b.QtyInMW * BLOCK_H;
    else if (b.QtyInMW < 0) sell -= b.QtyInMW * BLOCK_H;
  }
  for (const b of d.DailyTradePurchaseReport?.TradePurchaseDetails ?? []) buy += b.QtyInMW * BLOCK_H;
  for (const b of d.DailyTradeSellReport?.TradeSellDetails ?? []) {
    sell += ((b.HydroQtyMW ?? 0) + (b.WindQtyMW ?? 0) + (b.DREQtyMW ?? 0) + (b.OtherREQtyMW ?? 0)) * BLOCK_H;
  }
  return { buy, sell };
}

interface TradeBlock { period: string; qtyMw: number; rate: number; amount: number }

/** The day's 15-minute blocks for the sheet. RTM and DAM as IEX lists them; GDAM's purchase and sale merged per period, buy positive and sale negative. */
function tradeBlocks(d: DorDay): TradeBlock[] {
  const out = new Map<string, TradeBlock>();
  for (const b of d.DailyTradeReport?.TradeDetails ?? []) {
    out.set(b.Period, { period: b.Period, qtyMw: b.QtyInMW, rate: b.RateMWh, amount: b.AmountIn });
  }
  for (const b of d.DailyTradePurchaseReport?.TradePurchaseDetails ?? []) {
    const cur = out.get(b.Period);
    out.set(b.Period, {
      period: b.Period,
      qtyMw: (cur?.qtyMw ?? 0) + b.QtyInMW,
      rate: cur?.rate || b.RateMWh,
      amount: (cur?.amount ?? 0) + b.AmountIn,
    });
  }
  for (const b of d.DailyTradeSellReport?.TradeSellDetails ?? []) {
    const qty = (b.HydroQtyMW ?? 0) + (b.WindQtyMW ?? 0) + (b.DREQtyMW ?? 0) + (b.OtherREQtyMW ?? 0);
    const cur = out.get(b.Period);
    out.set(b.Period, {
      period: b.Period,
      qtyMw: (cur?.qtyMw ?? 0) - qty,
      rate: cur?.rate || b.RateMWh,
      amount: (cur?.amount ?? 0) + b.AmountIn,
    });
  }
  return [...out.values()];
}

const pairs = (src: Record<string, number> | undefined, labels: [string, string][]) =>
  labels.map(([k, label]) => ({ label, value: round2(src?.[k] ?? 0) }));

/** Remark1, Remark2, … in order, leaving out the empty ones */
const remarksOf = (r: Record<string, string> | undefined) =>
  Object.keys(r ?? {})
    .filter((k) => /^Remark\d+$/.test(k))
    .sort((a, b) => Number(a.slice(6)) - Number(b.slice(6)))
    .map((k) => (r?.[k] ?? '').trim())
    .filter(Boolean);

const round2 = (v: number) => Math.round(v * 100) / 100;
const round4 = (v: number) => Math.round(v * 10_000) / 10_000;
