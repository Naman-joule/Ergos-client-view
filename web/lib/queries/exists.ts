import 'server-only';
import type { Query } from '../db';

// Optional tables (loaded by later migrations): once one exists it stays, so a found table is remembered for the
// life of the server process and never asked about again. A missing one is asked about each time.
const seen = new Set<string>();

export async function tableExists(q: Query, table: string): Promise<boolean> {
  if (seen.has(table)) return true;
  const [r] = await q<{ ok: boolean }>('SELECT to_regclass($1) IS NOT NULL AS ok', [`public.${table}`]);
  if (r?.ok) seen.add(table);
  return !!r?.ok;
}

/** Memoise `fn` for the life of one transaction (one `q`), so a page asks the database for the same thing once. */
const perQuery = new WeakMap<Query, Map<string, Promise<unknown>>>();
export function memoOf(q: Query): Map<string, Promise<unknown>> {
  let m = perQuery.get(q);
  if (!m) { m = new Map(); perQuery.set(q, m); }
  return m;
}
export function once<T>(q: Query, key: string, fn: () => Promise<T>): Promise<T> {
  const m = memoOf(q);
  let p = m.get(key) as Promise<T> | undefined;
  if (!p) { p = fn(); m.set(key, p); }
  return p;
}
