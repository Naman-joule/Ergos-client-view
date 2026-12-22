import 'server-only';
import { currentUser, type SessionUser } from './auth';
import { withUser } from './db';
import { isDbId } from './db-id';
import { MONTH_RE } from './planning/calendar';
import { cleanMonth, cleanName, PlanError } from './planning/rules';
import { MAX_FILE_BYTES } from './planning/sheet-file';
import { planningReady } from './queries/planning';

// Shared by every /api/planning route: who may call it, what a request may hold, and how a refusal is worded.

const json = (status: number, body: unknown) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const MAX_JSON = 1024 * 1024;

/** A browser says where a request came from: a page on another site may not change plans with this user's cookie. */
function fromHere(req: Request): boolean {
  const site = req.headers.get('sec-fetch-site'), origin = req.headers.get('origin');
  if (site && site !== 'same-origin' && site !== 'none') return false;
  if (!origin) return true;
  try { return new URL(origin).host === (req.headers.get('x-forwarded-host') ?? req.headers.get('host')); } catch { return false; }
}

/** Wraps a handler: signed in, manage_planning, tables there; its return value is sent as JSON unless it is a Response. */
export const planningRoute = (run: (user: SessionUser, req: Request) => Promise<unknown>) => async (req: Request): Promise<Response> => {
  try {
    const user = await currentUser();
    if (!user) return json(401, { error: 'Sign in again.' });
    if (!user.permissions.has('manage_planning')) return json(403, { error: 'Planning is for Joulewise staff.' });
    if (req.method !== 'GET' && !fromHere(req)) return json(403, { error: 'This request came from another site.' });
    if (!(await withUser(user.id, planningReady))) return json(503, { error: 'Planning isn’t set up in the database yet: migration 026 has not run.' });
    const out = await run(user, req);
    return out instanceof Response ? out : json(200, out ?? { ok: true });
  } catch (e) {
    if (e instanceof PlanError) return json(e.status, { error: e.message });
    console.error('planning:', new URL(req.url).pathname, (e as Error).stack?.split('\n').slice(0, 5).join('\n') ?? e);
    return json(500, { error: 'Something went wrong on the server. Nothing was saved. Try again.' });
  }
};

export async function readBody(req: Request): Promise<Record<string, unknown>> {
  if (Number(req.headers.get('content-length') ?? 0) > MAX_JSON) throw new PlanError('The request is too large.', 413);
  if (!/^application\/json\b/i.test(req.headers.get('content-type') ?? '')) throw new PlanError('Send JSON.', 415);
  const text = await req.text();
  if (text.length > MAX_JSON) throw new PlanError('The request is too large.', 413);
  try { const b = JSON.parse(text); if (b && typeof b === 'object' && !Array.isArray(b)) return b; } catch { /* below */ }
  throw new PlanError('The request is not readable.');
}
export async function readForm(req: Request): Promise<{ form: FormData; file: { name: string; data: Uint8Array } }> {
  if (Number(req.headers.get('content-length') ?? 0) > MAX_FILE_BYTES + 512 * 1024) throw new PlanError('The file is over 4 MB. Send only the tables asked for.', 413);
  let form: FormData;
  try { form = await req.formData(); } catch { throw new PlanError('The upload is not readable. Try again.'); }
  const f = form.get('file');
  if (!(f instanceof File)) throw new PlanError('Choose a file.');
  if (f.size > MAX_FILE_BYTES) throw new PlanError('The file is over 4 MB. Send only the tables asked for.', 413);
  return { form, file: { name: cleanName(f.name, 'file'), data: new Uint8Array(await f.arrayBuffer()) } };
}
export function plantId(v: unknown): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d{1,9}$/.test(v) ? Number(v) : NaN;
  if (!isDbId(n)) throw new PlanError('Pick a factory.');
  return n;
}
export const month = cleanMonth;
export const isMonth = (v: unknown): v is string => typeof v === 'string' && MONTH_RE.test(v);
export const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const download = (f: { name: string; data: Uint8Array; type?: string }) => new Response(new Uint8Array(f.data), { headers: {
  'Content-Type': f.type ?? XLSX, 'Content-Disposition': `attachment; filename="${f.name}"`, 'Cache-Control': 'no-store' } });
