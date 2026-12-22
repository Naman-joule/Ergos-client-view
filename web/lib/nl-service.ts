import 'server-only';
import { SignJWT } from 'jose/jwt/sign';
import type { SessionUser } from './auth';

/**
 * Calls to the Ask Ergos service (nl_service on the Linux server). The browser never talks to it: these routes
 * check the session, then sign a short-lived token (sub = user id, perms, plants) with NL_SERVICE_SECRET,
 * which the service verifies. The service re-applies RLS for the user, so the token can't widen access.
 */
export const NL_PERMISSION = 'view_nl_query';

function config(): { url: string; secret: Uint8Array } | null {
  const url = process.env.NL_SERVICE_URL?.replace(/\/+$/, '');
  const s = process.env.NL_SERVICE_SECRET;
  if (!url || !s || s.length < 32) return null;
  return { url, secret: new TextEncoder().encode(s) };
}

export const nlConfigured = () => config() !== null;

async function token(user: SessionUser, plants: number[], secret: Uint8Array): Promise<string> {
  return new SignJWT({ perms: [...user.permissions], plants })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer('ergos-web')
    .setAudience('nl_service')
    .setSubject(String(user.id))
    .setIssuedAt()
    .setExpirationTime('60s')
    .sign(secret);
}

/** fetch() to the service as this user. Returns null when the service isn't configured. */
export async function nlFetch(user: SessionUser, path: string, init: RequestInit & { plants?: number[] } = {}): Promise<Response | null> {
  const c = config();
  if (!c) return null;
  const { plants = [], headers, ...rest } = init;
  return fetch(c.url + path, {
    ...rest,
    cache: 'no-store',
    headers: { ...(headers as Record<string, string> | undefined), Authorization: `Bearer ${await token(user, plants, c.secret)}` },
  });
}

export const jsonError = (status: number, message: string) =>
  Response.json({ error: message }, { status, headers: { 'Cache-Control': 'no-store' } });
