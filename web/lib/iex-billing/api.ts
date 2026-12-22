import 'server-only';
import { currentUser, type SessionUser } from '@/lib/auth';
import { withUser } from '@/lib/db';
import { BillingError } from './errors.ts';
import { billingReady } from './service.ts';

// Shared by the /api/iex-billing routes: who may call, how a request is read, how a refusal is worded.

export const json = (status: number, body: unknown) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/** A page on another site may not make statements or send email with this user's cookie. */
function fromHere(req: Request): boolean {
  const site = req.headers.get('sec-fetch-site'), origin = req.headers.get('origin');
  if (site && site !== 'same-origin' && site !== 'none') return false;
  if (!origin) return true;
  try { return new URL(origin).host === (req.headers.get('x-forwarded-host') ?? req.headers.get('host')); } catch { return false; }
}

/** Signed in with iex_billing (and iex_billing_make for anything but GET), tables there. */
export const billingRoute = (run: (user: SessionUser, req: Request) => Promise<unknown>) => async (req: Request): Promise<Response> => {
  try {
    const user = await currentUser();
    if (!user) return json(401, { error: 'Sign in again.' });
    if (!user.permissions.has('iex_billing')) return json(403, { error: 'IEX billing is for Joulewise staff.' });
    if (req.method !== 'GET') {
      if (!fromHere(req)) return json(403, { error: 'This request came from another site.' });
      if (!user.permissions.has('iex_billing_make')) return json(403, { error: 'Only an admin can make statements, record payments or send email.' });
    }
    if (!(await withUser(user.id, billingReady))) return json(503, { error: 'IEX billing isn’t set up in the database yet: migration 028 has not run.' });
    const out = await run(user, req);
    return out instanceof Response ? out : json(200, out ?? { ok: true });
  } catch (e) {
    if (e instanceof BillingError) return json(e.status, { error: e.message });
    console.error('iex-billing:', new URL(req.url).pathname, (e as Error).stack?.split('\n').slice(0, 5).join('\n') ?? e);
    return json(500, { error: 'Something went wrong on the server. Try again.' });
  }
};

export async function readBody(req: Request): Promise<Record<string, unknown>> {
  if (Number(req.headers.get('content-length') ?? 0) > 64 * 1024) throw new BillingError('The request is too large.', 413);
  // (the logo is the one upload, at /api/iex-billing/logo)
  if (!/^application\/json\b/i.test(req.headers.get('content-type') ?? '')) throw new BillingError('Send JSON.', 415);
  const text = await req.text();
  if (text.length > 64 * 1024) throw new BillingError('The request is too large.', 413);
  try { const b = JSON.parse(text); if (b && typeof b === 'object' && !Array.isArray(b)) return b; } catch { /* below */ }
  throw new BillingError('The request is not readable.');
}

export function idOf(v: unknown, what = 'plant'): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d{1,12}$/.test(v) ? Number(v) : NaN;
  if (!Number.isSafeInteger(n) || n <= 0) throw new BillingError(`Pick a ${what}.`);
  return n;
}
