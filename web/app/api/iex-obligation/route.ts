import { currentUser } from '@/lib/auth';
import { withUser } from '@/lib/db';
import { isDbId } from '@/lib/db-id';
import { fetchMarket, iexConfigured, iexDate, MARKETS, parseDay, type DorBody, type ReportDay, type Signatory } from '@/lib/iex-billing/dor';

export type { ReportDay };

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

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

  if (!iexConfigured()) return json(503, { ok: false, error: 'The IEX obligation report is not configured on the server.' });

  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const from = iexDate(y, m, 1);
  const to = iexDate(y, m, last);

  let bodies: { order: number; name: string; body: DorBody }[];
  try {
    bodies = await Promise.all(MARKETS.map(async (mk, order) => ({
      order, name: mk.name, body: await fetchMarket(portfolioId, mk.code, from, to),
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
      const day = parseDay(d, name);
      mBuy += day.buyMwh;
      mSell += day.sellMwh;
      mFunds += day.fundsPayinPayout;
      mAllIn += day.total;
      rows.push({ order, day });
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

const round2 = (v: number) => Math.round(v * 100) / 100;
const round3 = (v: number) => Math.round(v * 1000) / 1000;
