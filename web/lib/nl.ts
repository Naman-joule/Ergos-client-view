// Ask Ergos: shapes shared by the API routes and the chat page, plus the pure helpers (SSE parsing, scope
// parsing, turning a result + chart plan into chart series). No imports: also used by the node:test suite.

export type ChartType = 'line' | 'bar' | 'stacked_bar' | 'heatmap' | 'kpi' | 'table';
export interface NlChart { type: ChartType; x: string | null; y: string[]; series: string | null; title: string }
export type Cell = string | number | boolean | null;

export interface NlResult {
  /** always null in the browser: the API removes the SQL (redactSseBlock, redactMessage) */
  columns: string[]; rows: Cell[][]; chart: NlChart | null; assumptions: string[]; sql: string | null;
  row_count: number; cached: boolean;
  /** set when shown from a saved conversation: when the data was read (ISO), and whether only part was kept */
  as_of?: string; truncated?: boolean;
}

/** One server-sent event from the service. */
export type NlEvent =
  | { event: 'conversation'; data: { conversation_id: number } }
  | { event: 'status'; data: { stage: 'routing' | 'writing_sql' | 'running' | 'summarising' } }
  | { event: 'answer'; data: { text: string; kind: 'help' | 'out_of_scope' | 'clarification' } }
  | { event: 'result'; data: NlResult }
  | { event: 'summary'; data: { text: string } }
  | { event: 'error'; data: { message: string } }
  | { event: 'done'; data: { message_id: number | null; latency_ms: number } };

export interface ConversationRow { id: number; title: string | null; updated_at: string }
export interface StoredMessage {
  id: number; question: string; intent: string | null; sql: string | null; chart: NlChart | null;
  assumptions: string[] | null; row_count: number | null; summary: string | null; error: string | null;
  feedback: number | null; created_at: string;
  /** the result as saved with the answer (migration 030); null for older answers */
  result?: { columns: string[]; rows: Cell[][]; truncated: boolean } | null;
  /** true when the answer ran a query: set by the API, which removes `sql` itself */
  has_data?: boolean;
}

/**
 * The SQL behind an answer never leaves the server, for any role. These take it out of what the API sends the browser:
 * a stored message (keeping `has_data` so the panel still knows it was a data answer), and the service's
 * event stream, block by block ("event: result" carries the SQL; every other event passes through untouched).
 */
export function redactMessage(m: StoredMessage): StoredMessage {
  return { ...m, sql: null, has_data: m.has_data ?? !!m.sql };
}

export function redactSseBlock(block: string): string {
  if (!/^event: result$/m.test(block)) return block;
  return block.replace(/^data: (.*)$/m, (line, json: string) => {
    try {
      return `data: ${JSON.stringify({ ...JSON.parse(json), sql: null })}`;
    } catch {
      return 'data: {}';   // unparseable: drop it rather than pass the SQL through
    }
  });
}

/** A text/event-stream body with redactSseBlock applied to every event. */
export function redactSseStream(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const dec = new TextDecoder(), enc = new TextEncoder();
  let buf = '';
  return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, out) {
      buf += dec.decode(chunk, { stream: true });
      let i: number;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        out.enqueue(enc.encode(redactSseBlock(buf.slice(0, i)) + '\n\n'));
        buf = buf.slice(i + 2);
      }
    },
    flush(out) {
      buf += dec.decode();
      if (buf) out.enqueue(enc.encode(redactSseBlock(buf)));
    },
  }));
}

/**
 * Incremental parser for a text/event-stream body. Feed it decoded text as it arrives; it returns the
 * complete events seen so far and keeps any partial one for the next chunk. Unknown or malformed events are skipped.
 */
export function sseParser() {
  let buf = '';
  return (chunk: string): NlEvent[] => {
    buf += chunk.replace(/\r\n?/g, '\n');
    const out: NlEvent[] = [];
    let cut: number;
    while ((cut = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, cut);
      buf = buf.slice(cut + 2);
      let event = 'message';
      const data: string[] = [];
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      }
      if (!data.length) continue;
      try { out.push({ event, data: JSON.parse(data.join('\n')) } as NlEvent); } catch { /* skip */ }
    }
    return out;
  };
}

/**
 * The scope the user picked on the page: '' (every plant they can see), 'c<client id>' (that client's plants)
 * or 'p<plant id>'. Returns null for anything else. Which plants these are is decided on the server, from
 * the plants the database lets this user see.
 */
export function parseScope(v: unknown): { kind: 'all' } | { kind: 'client' | 'plant'; id: number } | null {
  if (v == null || v === '') return { kind: 'all' };
  const m = typeof v === 'string' ? /^([cp])([1-9]\d{0,9})$/.exec(v) : null;
  return m ? { kind: m[1] === 'c' ? 'client' : 'plant', id: Number(m[2]) } : null;
}

export function plantsForScope(scope: NonNullable<ReturnType<typeof parseScope>>,
  plants: { plant_id: number; client_id: number }[]): number[] | null {
  if (scope.kind === 'all') return [];                 // empty = no narrowing; RLS still limits rows
  const ids = plants.filter((p) => (scope.kind === 'client' ? p.client_id : p.plant_id) === scope.id).map((p) => p.plant_id);
  return ids.length ? ids : null;                      // null: not one of this user's plants
}

const num = (v: Cell): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const label = (v: Cell): string => (v == null ? '—' : String(v));

export interface Shaped {
  /** x-axis labels, in the order the rows gave them */
  x: string[];
  series: { key: string; label: string; values: (number | null)[] }[];
}

/**
 * Chart series from a result: with a `series` column, one series per distinct value of it (first y column);
 * otherwise one series per y column. Returns null when the plan doesn't fit the columns (then show the table).
 * At most `maxSeries` series: the rest are dropped, largest totals kept.
 */
export function shapeSeries(columns: string[], rows: Cell[][], chart: NlChart, maxSeries = 8): Shaped | null {
  const col = (name: string | null) => (name ? columns.indexOf(name) : -1);
  const xi = col(chart.x);
  const ys = chart.y.map(col).filter((i) => i >= 0);
  if (xi < 0 || !ys.length || !rows.length) return null;
  const x: string[] = [];
  const at = new Map<string, number>();
  for (const r of rows) {
    const k = label(r[xi]);
    if (!at.has(k)) { at.set(k, x.length); x.push(k); }
  }
  let series: Shaped['series'];
  const si = col(chart.series);
  if (si >= 0) {
    const by = new Map<string, (number | null)[]>();
    for (const r of rows) {
      const s = label(r[si]);
      if (!by.has(s)) by.set(s, Array(x.length).fill(null));
      by.get(s)![at.get(label(r[xi]))!] = num(r[ys[0]!]);
    }
    series = [...by].map(([k, values]) => ({ key: k, label: k, values }));
  } else {
    series = ys.map((i) => {
      const values: (number | null)[] = Array(x.length).fill(null);
      for (const r of rows) values[at.get(label(r[xi]))!] = num(r[i]);
      return { key: columns[i]!, label: humanize(columns[i]!), values };
    });
  }
  series = series.filter((s) => s.values.some((v) => v != null));
  if (!series.length) return null;
  if (series.length > maxSeries) {
    const total = (s: Shaped['series'][number]) => s.values.reduce<number>((a, v) => a + Math.abs(v ?? 0), 0);
    const keep = new Set([...series].sort((a, b) => total(b) - total(a)).slice(0, maxSeries).map((s) => s.key));
    series = series.filter((s) => keep.has(s.key));
  }
  return { x, series };
}

/** 'landed_cost_rs_per_kwh' -> 'Landed cost rs per kwh' */
export function humanize(col: string): string {
  const s = col.replace(/_/g, ' ').trim();
  return s ? s[0]!.toUpperCase() + s.slice(1) : col;
}

/** A short x-axis label: ISO dates and timestamps lose the parts that don't vary. */
export function shortX(v: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(v);
  if (!m) return v.length > 14 ? v.slice(0, 13) + '…' : v;
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const d = `${Number(m[3])} ${MON[Number(m[2]) - 1]}`;
  return m[4] && `${m[4]}:${m[5]}` !== '00:00' ? `${d} ${m[4]}:${m[5]}` : d;
}

/** Up to `n` evenly spaced tick positions over `len` points. */
export function tickIndexes(len: number, n = 8): number[] {
  if (len <= n) return Array.from({ length: len }, (_, i) => i);
  const step = (len - 1) / (n - 1);
  return Array.from({ length: n }, (_, i) => Math.round(i * step));
}
