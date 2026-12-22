import { currentUser } from '@/lib/auth';
import { withUser } from '@/lib/db';
import { loadScope } from '@/lib/queries/scope';
import { NL_PERMISSION, jsonError, nlConfigured } from '@/lib/nl-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/nl/scope: the plants the Ask Ergos panel can be narrowed to (RLS decides), grouped by client. */
export async function GET() {
  const user = await currentUser();
  if (!user) return jsonError(401, 'Sign in first.');
  if (!user.permissions.has(NL_PERMISSION)) return jsonError(403, 'You do not have access to Ask Ergos.');
  const scope = await withUser(user.id, (q) => loadScope(q));
  const groups = scope.clients.map((c) => ({
    id: c.client_id, name: c.alias_name || c.name,
    plants: scope.plants.filter((p) => p.client_id === c.client_id).map((p) => ({ id: p.plant_id, name: p.name })),
  }));
  return Response.json({ configured: nlConfigured(), groups }, { headers: { 'Cache-Control': 'private, no-store' } });
}
