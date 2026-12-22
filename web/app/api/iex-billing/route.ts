import { withUser } from '@/lib/db';
import { istToday } from '@/lib/time';
import { billingRoute, idOf, readBody } from '@/lib/iex-billing/api';
import { addDays, daysIn } from '@/lib/iex-billing/calc';
import { BillingError } from '@/lib/iex-billing/errors';
import { billingFilesConfigured } from '@/lib/iex-billing/files';
import { mailFrom, mailMode } from '@/lib/iex-billing/mailer';
import {
  advanceFor, billingPlants, cancelStatement, dayReportsReady, emailsOf, getLogo, isIso, lastRecipients, latestSynced, makeStatement, previewEmail,
  readEmailRequest, sendEmail, statementsOf, tradedDays,
} from '@/lib/iex-billing/service';
import { iexConfigured } from '@/lib/iex-billing/dor';
import { addWalletEntry, voidWalletEntry, walletOf } from '@/lib/iex-billing/wallet';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// fetching a month of day reports from IEX takes a while
export const maxDuration = 300;

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const monthEnd = (m: string) => { const [y, mo] = m.split('-').map(Number); return `${m}-${String(new Date(Date.UTC(y!, mo!, 0)).getUTCDate()).padStart(2, '0')}`; };

/**
 * GET /api/iex-billing?plant=7&month=2026-11 — the page: plants, the month's traded days, statements, emails, the wallet.
 * GET /api/iex-billing?plant=7&from=…&to=… — the traded days in a range not on a statement yet, for "Make statement".
 * GET /api/iex-billing?plant=7&advanceFrom=…&advanceTo=… — the suggested funding for those days.
 */
export const GET = billingRoute(async (user, req) => {
  const u = new URL(req.url), today = istToday();
  return withUser(user.id, async (q) => {
    const plants = await billingPlants(q);
    if (!plants.length) return { plants, plant: null };
    const asked = u.searchParams.get('plant');
    const plantId = asked ? idOf(asked) : plants[0]!.id;
    if (!plants.some((p) => p.id === plantId)) throw new BillingError('IEX billing isn’t switched on for this plant, or you can’t see it.', 404);

    const from = u.searchParams.get('from'), to = u.searchParams.get('to');
    if (from || to) {
      if (!isIso(from) || !isIso(to) || to < from) throw new BillingError('Pick a from and a to date.');
      if (daysIn(from, to) > 400) throw new BillingError('That range is too long.');
      const all = await tradedDays(q, plantId, from, to), open = all.filter((d) => d.statementId == null);
      return {
        days: open, stated: all.length - open.length,
        totals: { count: open.length, dates: new Set(open.map((d) => d.date)).size, amount: open.reduce((s, d) => s + d.amount, 0),
          mwh: Math.round(open.reduce((s, d) => s + d.mwh, 0) * 10_000) / 10_000 },
      };
    }
    const af = u.searchParams.get('advanceFrom'), at = u.searchParams.get('advanceTo');
    if (af || at) {
      if (!isIso(af) || !isIso(at) || at < af) throw new BillingError('Pick a from and a to date.');
      if (daysIn(af, at) > 92) throw new BillingError('At most 92 days of funding.');
      return { suggestion: await advanceFor(q, plantId, af, at) };
    }

    const latest = await latestSynced(q, plantId);
    const m = u.searchParams.get('month');
    const month = m && MONTH.test(m) ? m : (latest ?? today).slice(0, 7);
    const [days, statements, emails, wallet, last] = await Promise.all([
      tradedDays(q, plantId, `${month}-01`, monthEnd(month)), statementsOf(q, plantId), emailsOf(q, plantId), walletOf(q, plantId), lastRecipients(q, plantId),
    ]);
    const advFrom = addDays(today, 1), advTo = addDays(today, 7);
    return {
      plants, plant: plantId, month, today, latest, days, statements, emails, wallet, lastRecipients: last,
      advance: { from: advFrom, to: advTo, suggestion: await advanceFor(q, plantId, advFrom, advTo) },
      canMake: user.permissions.has('iex_billing_make'),
      ready: { iex: iexConfigured(), dayReports: dayReportsReady(), files: billingFilesConfigured(), mail: mailMode(), from: mailFrom() || null, logo: Boolean(await getLogo()) },
    };
  });
});

/** POST /api/iex-billing {action: 'statement' | 'cancel' | 'wallet-add' | 'wallet-void' | 'email-preview' | 'email-send', …} */
export const POST = billingRoute(async (user, req) => {
  const b = await readBody(req);
  switch (b.action) {
    case 'statement':
      return makeStatement(user, idOf(b.plant), String(b.from ?? ''), String(b.to ?? ''));
    case 'cancel':
      return cancelStatement(user, idOf(b.id, 'statement'), String(b.reason ?? ''));
    case 'wallet-add':
      return addWalletEntry(user, idOf(b.plant), b);
    case 'wallet-void':
      return voidWalletEntry(user, idOf(b.id, 'entry'), String(b.reason ?? ''));
    case 'email-preview':
      idOf(b.plant);
      return previewEmail(user, readEmailRequest(b));
    case 'email-send':
      idOf(b.plant);
      return sendEmail(user, readEmailRequest(b));
    default:
      throw new BillingError('Unknown action.');
  }
});
