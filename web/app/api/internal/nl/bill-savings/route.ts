import { withUser } from '@/lib/db';
import { loadScope } from '@/lib/queries/scope';
import { istToday } from '@/lib/time';
import { NL_PERMISSION, jsonError } from '@/lib/nl-service';
import {
  MAX_PLANT_MONTHS, loadBillSavingsRows, monthsBetween, parseRequest, pickPlants, verifyServiceToken,
} from '@/lib/nl-bill-savings';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * POST /api/internal/nl/bill-savings: called by the Ask Ergos service, never the browser (no session cookie; the
 * middleware skips /api/internal/). Body {plants: string[] | null, from: 'YYYY-MM', to: 'YYYY-MM'}, consumption
 * months. Returns the Savings page's own figures per plant and month (lib/nl-bill-savings.ts), as the token's user:
 * RLS limits the plants, and the user must still be active with view_nl_query and view_savings.
 */
export async function POST(req: Request) {
  const claims = await verifyServiceToken(req.headers.get('authorization'));
  if (!claims) return jsonError(401, 'invalid service token');
  const parsed = parseRequest(await req.json().catch(() => null));
  if (typeof parsed === 'string') return jsonError(400, parsed);
  const months = monthsBetween(parsed.from, parsed.to);

  const out = await withUser(claims.userId, async (q) => {
    const [u] = await q<{ is_active: boolean; permissions: string[] }>('SELECT is_active, permissions FROM app_session_user()');
    if (!u?.is_active || !u.permissions.includes(NL_PERMISSION) || !u.permissions.includes('view_savings')) return null;
    const scope = await loadScope(q);
    const { plants, unknown } = pickPlants(scope.plants, claims.plants, parsed.plants);
    if (plants.length * months.length > MAX_PLANT_MONTHS) return { tooMany: plants.length * months.length } as const;
    const rows = await loadBillSavingsRows(q, plants, months, istToday());
    return { rows, unknown_plants: unknown } as const;
  });
  if (!out) return jsonError(403, 'no access to savings');
  if ('tooMany' in out) {
    return jsonError(422, `that is ${out.tooMany} plant-months; at most ${MAX_PLANT_MONTHS} per question, so narrow the plants or months`);
  }
  return Response.json(out, { headers: { 'Cache-Control': 'no-store' } });
}
