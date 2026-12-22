import { billingRoute, idOf } from '@/lib/iex-billing/api';
import { BillingError } from '@/lib/iex-billing/errors';
import { statementFile } from '@/lib/iex-billing/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/iex-billing/file?id=…&kind=docx|pdf — a statement's Word file or PDF as made, checked against its hash. */
export const GET = billingRoute(async (user, req) => {
  const u = new URL(req.url), kind = u.searchParams.get('kind');
  if (kind !== 'docx' && kind !== 'pdf') throw new BillingError('Ask for the docx or the pdf.');
  const f = await statementFile(user, idOf(u.searchParams.get('id'), 'statement'), kind);
  const ascii = f.name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
  return new Response(new Uint8Array(f.data), { headers: {
    'Content-Type': f.type, 'Content-Disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(f.name)}`,
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
});
