import { z } from 'zod';
import { currentUser } from '@/lib/auth';
import { withUser } from '@/lib/db';
import { loadScope } from '@/lib/queries/scope';
import { parseScope, plantsForScope, type NlResult } from '@/lib/nl';
import { NL_PERMISSION, jsonError, nlFetch } from '@/lib/nl-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const Body = z.object({ scope: z.string().max(12).optional() });

/**
 * POST /api/nl/messages/<id>/rerun {scope?}: runs a saved answer's SQL again (no AI call), for answers saved
 * before results were kept. The service checks the message is the user's and re-validates the SQL.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await currentUser();
  if (!user) return jsonError(401, 'Sign in first.');
  if (!user.permissions.has(NL_PERMISSION)) return jsonError(403, 'You do not have access to Ask Ergos.');
  const { id } = await params;
  if (!/^[1-9]\d{0,17}$/.test(id)) return jsonError(400, 'Bad request.');
  const scope = parseScope(Body.safeParse(await req.json().catch(() => ({}))).data?.scope);
  if (!scope) return jsonError(400, 'Unknown plant selection.');
  let plants: number[] | null = [];
  if (scope.kind !== 'all') {
    plants = plantsForScope(scope, (await withUser(user.id, (q) => loadScope(q))).plants);
    if (!plants) return jsonError(404, 'That plant is not available to you.');
  }
  try {
    const r = await nlFetch(user, `/messages/${id}/rerun`, { method: 'POST', plants });
    if (!r) return jsonError(503, 'Ask Ergos is not configured on this server.');
    if (r.status === 404) return jsonError(404, 'Answer not found.');
    if (r.status === 429) return jsonError(429, 'Too many requests. Please wait a few minutes.');
    if (r.status === 422) return jsonError(422, 'That saved query can’t be run any more. Ask the question again.');
    if (!r.ok) return jsonError(502, 'Could not load the data.');
    const out = (await r.json()) as NlResult;
    // the SQL stays on the server
    return Response.json({ ...out, sql: null }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return jsonError(502, 'Ask Ergos is unreachable right now.');
  }
}
