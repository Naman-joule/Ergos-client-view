import { billingRoute } from '@/lib/iex-billing/api';
import { BillingError } from '@/lib/iex-billing/errors';
import { getLogo, saveLogo } from '@/lib/iex-billing/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/iex-billing/logo — the logo the statements and emails carry (404 when none is uploaded). */
export const GET = billingRoute(async () => {
  const logo = await getLogo();
  if (!logo) throw new BillingError('No logo is uploaded yet.', 404);
  return new Response(new Uint8Array(logo.data), { headers: {
    'Content-Type': logo.type === 'png' ? 'image/png' : 'image/jpeg', 'Cache-Control': 'private, max-age=60', 'X-Content-Type-Options': 'nosniff' } });
});

/** POST /api/iex-billing/logo — the image itself as the body (PNG or JPEG, up to 2 MB). Admin. */
export const POST = billingRoute(async (user, req) => {
  if (Number(req.headers.get('content-length') ?? 0) > 2 * 1024 * 1024) throw new BillingError('The logo is over 2 MB.', 413);
  if (!/^image\/(png|jpeg)$/i.test(req.headers.get('content-type') ?? '')) throw new BillingError('Send a PNG or JPEG image.', 415);
  const data = new Uint8Array(await req.arrayBuffer());
  await saveLogo(user, data);
  return { ok: true };
});
