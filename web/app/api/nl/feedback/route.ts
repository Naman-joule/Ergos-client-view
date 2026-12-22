import { z } from 'zod';
import { currentUser } from '@/lib/auth';
import { NL_PERMISSION, jsonError, nlFetch } from '@/lib/nl-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.object({ messageId: z.number().int().positive(), value: z.union([z.literal(1), z.literal(-1)]) });

/** POST /api/nl/feedback {messageId, value: 1 | -1}. The service only accepts feedback on the user's own answers. */
export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return jsonError(401, 'Sign in first.');
  if (!user.permissions.has(NL_PERMISSION)) return jsonError(403, 'You do not have access to Ask Ergos.');
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(400, 'Bad request.');
  try {
    const r = await nlFetch(user, '/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message_id: parsed.data.messageId, value: parsed.data.value }),
    });
    if (!r) return jsonError(503, 'Ask Ergos is not configured on this server.');
    if (r.status === 404) return jsonError(404, 'Answer not found.');
    if (!r.ok) return jsonError(502, 'Could not save the feedback.');
    return Response.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return jsonError(502, 'Ask Ergos is unreachable right now.');
  }
}
