import { currentUser } from '@/lib/auth';
import { withUser } from '@/lib/db';
import { isDbId } from '@/lib/db-id';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** IEX's date format: 01-Sep-2026 */
const iexDate = (y: number, m: number, d: number) => `${String(d).padStart(2, '0')}-${MON[m - 1]}-${y}`;
/** A 15-minute block is a quarter of an hour: MW × 0.25 = MWh */
const BLOCK_H = 0.25;

/**
 * The IEX markets the portfolio trades in, by IEX's Market code: 1 = DAM (day-ahead), 5 = RTM (real-time),
 * 6 = GDAM (green day-ahead). Code 7 is valid but has no data for these portfolios in the last year, so it is left out.
 */
const MARKETS: { code: number; name: string }[] = [
  { code: 1, name: 'DAM' },
  { code: 5, name: 'RTM' },
  { code: 6, name: 'GDAM' },
];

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

interface Signatory { Name?: string; Designation?: string }

interface DorDay {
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

interface DorBody {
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

/** Plants that get no IEX report of their own (kept in step with NO_IEX_PLANTS in sync/iex_dor.py). */
const NO_IEX_PLANTS = new Set([9]);

/**
 * GET /api/iex-obligation?plant=<plant id>&month=YYYY-MM
 * The IEX obligation reports for the plant's portfolio, for the whole month, in every market it trades (DAM, RTM, GDAM),
 * as IEX gives them: each day's summary (funds payin/payout, charges, fees, GST, total), remarks and 96 trade blocks,
 * plus the totals by market and for the month, and the authorised signatory. The portfolio comes from
 * plant_market_mapping. The IEX login and token are read from the server's environment (IEX_DOR_LOGIN_USER_ID,
 * IEX_DOR_BEARER_TOKEN) and are never sent to the browser.
 */
export async function GET(req: Request) {
  const user = await currentUser();
  if (!user) return json(401, { ok: false, error: 'Sign in to view the obligation report.' });
  if (!user.permissions.has('view_billing')) return json(403, { ok: false, error: 'You do not have access to billing.' });

  const sp = new URL(req.url).searchParams;
  const plant = Number(sp.get('plant'));
  const month = /^(\d{4})-(\d{2})$/.exec(sp.get('month') ?? '');
  if (!isDbId(plant) || !month) return json(400, { ok: false, error: 'Bad request.' });
  const y = Number(month[1]);
  const m = Number(month[2]);
  if (m < 1 || m > 12) return json(400, { ok: false, error: 'Bad month.' });

  // Plant 9 shares portfolio N2UP0AEV0001 with plant 7, whose purchases are reported under plant 7 only (see sync/iex_dor.py).
  if (NO_IEX_PLANTS.has(plant)) return json(404, { ok: false, error: 'IEX purchases for this plant are reported under another plant.' });

  const portfolios = await withUser(user.id, (q) => q<{ portfolio_id: string }>(
    'SELECT DISTINCT portfolio_id FROM plant_market_mapping WHERE plant_id = $1 AND is_active ORDER BY portfolio_id', [plant]));
  if (portfolios.length === 0) return json(404, { ok: false, error: 'No IEX portfolio is mapped to this plant.' });
  if (portfolios.length > 1) return json(409, { ok: false, error: 'This plant has more than one IEX portfolio; the report needs one.' });
  const portfolioId = portfolios[0]!.portfolio_id;

  const login = process.env.IEX_DOR_LOGIN_USER_ID;
  const token = process.env.IEX_DOR_BEARER_TOKEN;
  if (!login || !token) return json(503, { ok: false, error: 'The IEX obligation report is not configured on the server.' });

  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const from = iexDate(y, m, 1);
  const to = iexDate(y, m, last);

  let bodies: { order: number; name: string; body: DorBody }[];
  try {
    bodies = await Promise.all(MARKETS.map(async (mk, order) => ({
      order, name: mk.name, body: await fetchMarket(login, token, portfolioId, mk.code, from, to),
    })));
  } catch (e) {
    return json(502, { ok: false, error: e instanceof Error ? e.message : 'IEX did not return the obligation report.' });
  }

  const rows: { order: number; day: ReportDay }[] = [];
  const byMarket: { market: string; daysReported: number; buyMwh: number; sellMwh: number; fundsPayinPayout: number; totalAllIn: number }[] = [];
  let signatory: Signatory | null = null;
  for (const { order, name, body } of bodies) {
    const dor = body.ResponseBody?.DOR ?? [];
    signatory = signatory ?? body.ResponseBody?.AuthorisedSignatory ?? null;
    let mBuy = 0;
    let mSell = 0;
    let mFunds = 0;
    let mAllIn = 0;
    for (const d of dor) {
      const cat = d.Category ?? {};
      const blocks = tradeBlocks(d);
      const { buy: dayBuy, sell: daySell } = tradeVolumes(d);
      const dayFunds = cat.FundsPayinPayout ?? d.DailyTradeReport?.TotalAmountIn ?? 0;
      const dayTotal = cat.Total ?? dayFunds;
      mBuy += dayBuy;
      mSell += daySell;
      mFunds += dayFunds;
      mAllIn += dayTotal;
      rows.push({
        order,
        day: {
          date: d.DeliveryDate,
          market: d.Market ?? name,
          entityId: d.EntityId ?? null,
          entityName: d.EntityName ?? null,
          portfolioId: d.PortfolioId ?? null,
          portfolioName: d.PortfolioName ?? null,
          buyMwh: round3(dayBuy),
          sellMwh: round3(daySell),
          fundsPayinPayout: round2(dayFunds),
          charges: pairs(cat.Charges, CHARGE_LABELS),
          fees: round2(cat.Fees ?? 0),
          gst: pairs(cat.GSTDetails, GST_LABELS),
          total: round2(dayTotal),
          remarks: remarksOf(d.Remarks),
          blocks: blocks.map((b) => ({ period: b.period, qtyMw: b.qtyMw, rate: b.rate, amount: round2(b.amount) })),
        },
      });
    }
    byMarket.push({
      market: name,
      daysReported: dor.length,
      buyMwh: round3(mBuy),
      sellMwh: round3(mSell),
      fundsPayinPayout: round2(mFunds),
      totalAllIn: round2(mAllIn),
    });
  }
  rows.sort((a, b) => a.day.date.localeCompare(b.day.date) || a.order - b.order);
  const days = rows.map((r) => r.day);

  const first = days[0];
  const totals = byMarket.reduce(
    (t, k) => ({
      buy: t.buy + k.buyMwh, sell: t.sell + k.sellMwh, funds: t.funds + k.fundsPayinPayout, allIn: t.allIn + k.totalAllIn,
    }),
    { buy: 0, sell: 0, funds: 0, allIn: 0 },
  );
  return json(200, {
    ok: true,
    title: 'Daily obligation summary report',
    entityId: first?.entityId ?? null,
    entityName: first?.entityName ?? null,
    portfolioId,
    portfolioName: first?.portfolioName ?? null,
    signatory,
    month: `${MON[m - 1]} ${y}`,
    from,
    to,
    daysInMonth: last,
    daysReported: new Set(days.map((d) => d.date)).size,
    markets: byMarket,
    totalBuyMwh: round3(totals.buy),
    totalSellMwh: round3(totals.sell),
    totalFundsPayinPayout: round2(totals.funds),
    totalAllIn: round2(totals.allIn),
    days,
  });
}

/** Bought and sold MWh for a day. RTM and DAM come as one list with signed quantities (sale negative); GDAM as a purchase report and a sale report, the sale split by source. A 15-minute block's MW x 0.25 = MWh. */
function tradeVolumes(d: DorDay): { buy: number; sell: number } {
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

/**
 * One IEX request for one market over the month. IEX allows at most 90 days a request, and a month is at most 31.
 * "No data found" is an empty month for that market, not an error.
 */
async function fetchMarket(login: string, token: string, portfolioId: string, market: number, from: string, to: string): Promise<DorBody> {
  const params = new URLSearchParams({
    FromDate: from, ToDate: to, PortfolioId: portfolioId, ReportType: 'JSON', Market: String(market), WithISTS: '0',
  });
  const headers: Record<string, string> = { LoginUserId: login, Authorization: `Bearer ${token}` };
  if (process.env.IEX_DOR_COOKIE) headers.Cookie = process.env.IEX_DOR_COOKIE;

  let res: Response;
  try {
    res = await fetch(`https://energx.iexindia.com/cns/api/idamrtm/v1/dor?${params}`, {
      headers, signal: AbortSignal.timeout(30_000), cache: 'no-store',
    });
  } catch {
    throw new Error('IEX did not answer. Try again in a few minutes.');
  }
  if (!res.ok) throw new Error(`IEX returned ${res.status} for the obligation report.`);

  const body = (await res.json().catch(() => null)) as DorBody | null;
  if (!body) throw new Error('IEX sent a report in a form ergOS does not read.');
  const code = body.ResponseStatus?.Code;
  if (code && code !== 'CNSAPI-200') throw new Error(`IEX: ${body.ResponseStatus?.Message ?? 'the obligation report failed'}.`);
  // A month with no trades in this market comes back as a success with no body
  return { ...body, ResponseBody: body.ResponseBody ?? { DOR: [] } };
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
const round3 = (v: number) => Math.round(v * 1000) / 1000;
