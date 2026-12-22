import { currentUser } from '@/lib/auth';
import { NL_PERMISSION, jsonError, nlFetch } from '@/lib/nl-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/nl/conversations: the user's recent conversations, newest first. */
export async function GET() {
  const user = await currentUser();
  if (!user) return jsonError(401, 'Sign in first.');
  if (!user.permissions.has(NL_PERMISSION)) return jsonError(403, 'You do not have access to Ask Ergos.');
  try {
    const r = await nlFetch(user, '/conversations');
    if (!r) return jsonError(503, 'Ask Ergos is not configured on this server.');
    if (!r.ok) return jsonError(502, 'Could not load conversations.');
    return Response.json(await r.json(), { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return jsonError(502, 'Ask Ergos is unreachable right now.');
  }
}
