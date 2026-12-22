import { currentUser } from '@/lib/auth';
import { NL_PERMISSION, jsonError, nlFetch } from '@/lib/nl-service';
import { redactMessage, type StoredMessage } from '@/lib/nl';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/nl/conversations/<id>: the turns of one of the user's conversations (the service checks ownership). */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await currentUser();
  if (!user) return jsonError(401, 'Sign in first.');
  if (!user.permissions.has(NL_PERMISSION)) return jsonError(403, 'You do not have access to Ask Ergos.');
  const { id } = await params;
  if (!/^[1-9]\d{0,17}$/.test(id)) return jsonError(400, 'Bad request.');
  try {
    const r = await nlFetch(user, `/conversations/${id}`);
    if (!r) return jsonError(503, 'Ask Ergos is not configured on this server.');
    if (!r.ok) return jsonError(502, 'Could not load the conversation.');
    // the stored error is for the logs (it can name hosts and SQL errors): the browser only learns that it failed
    // and the SQL stays on the server (has_data says whether a query ran)
    const rows = (await r.json()) as StoredMessage[];
    return Response.json(rows.map((m) => {
      const out: StoredMessage = { ...m, has_data: !!m.sql, error: m.error ? 'failed' : null };
      return redactMessage(out);
    }), { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return jsonError(502, 'Ask Ergos is unreachable right now.');
  }
}
