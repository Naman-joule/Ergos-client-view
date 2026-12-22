import { z } from 'zod';
import { currentUser } from '@/lib/auth';
import { withUser } from '@/lib/db';
import { loadScope } from '@/lib/queries/scope';
import { parseScope, plantsForScope, redactSseStream } from '@/lib/nl';
import { NL_PERMISSION, jsonError, nlFetch } from '@/lib/nl-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const Body = z.object({
  question: z.string().trim().min(2).max(1000),
  conversationId: z.number().int().positive().nullish(),
  scope: z.string().max(12).optional(),
});

/**
 * POST /api/nl/ask {question, conversationId?, scope?} → text/event-stream from the Ask Ergos service.
 * The scope ('', 'c<client>', 'p<plant>') is resolved here against the plants RLS lets this user see.
 */
export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return jsonError(401, 'Sign in to ask questions.');
  if (!user.permissions.has(NL_PERMISSION)) return jsonError(403, 'You do not have access to Ask Ergos.');

  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(400, 'Ask a question of 2 to 1000 characters.');
  const scope = parseScope(parsed.data.scope);
  if (!scope) return jsonError(400, 'Unknown plant selection.');
  let plants: number[] | null = [];
  if (scope.kind !== 'all') {
    const visible = await withUser(user.id, (q) => loadScope(q));
    plants = plantsForScope(scope, visible.plants);
    if (!plants) return jsonError(404, 'That plant is not available to you.');
  }

  let upstream: Response | null;
  try {
    upstream = await nlFetch(user, '/ask', {
      method: 'POST',
      plants,
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({ question: parsed.data.question, conversation_id: parsed.data.conversationId ?? null }),
      signal: req.signal,
    });
  } catch (e) {
    console.error('nl/ask: service unreachable:', (e as Error).message);
    return jsonError(502, 'Ask Ergos is unreachable right now. Please try again shortly.');
  }
  if (!upstream) return jsonError(503, 'Ask Ergos is not configured on this server.');
  if (upstream.status === 429) return jsonError(429, 'You have asked a lot of questions in a short time. Please wait a few minutes.');
  if (!upstream.ok || !upstream.body) {
    console.error('nl/ask: service answered', upstream.status);
    return jsonError(502, 'Ask Ergos could not take the question. Please try again.');
  }
  // the SQL stays on the server: no browser receives it, whatever the user's role
  return new Response(redactSseStream(upstream.body), {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
}
