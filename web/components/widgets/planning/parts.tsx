'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

// Small pieces the planning pages share: number and date wording, requests, a number box, a hover card and dialogs.

export const fmt = (v: number | null | undefined, d = 0) => (v == null || !Number.isFinite(v) ? '–' : v.toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d }));
export const rs = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? '–' : `${v < 0 ? '−' : ''}₹${fmt(Math.abs(v))}`);
export const sgn = (v: number, d = 0) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${fmt(Math.abs(v), d)}`;
export const cap1 = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const at = (d: string) => new Date(`${d}T00:00:00Z`);
const say = (d: string, o: Intl.DateTimeFormatOptions) => at(d).toLocaleDateString('en-IN', { ...o, timeZone: 'UTC' });
export const dLong = (d: string) => say(d, { weekday: 'short', day: 'numeric', month: 'short' });
export const dShort = (d: string) => say(d, { day: 'numeric', month: 'short' });
export const dDay = (d: string) => `${say(d, { weekday: 'short' })} ${Number(d.slice(8))}`;
export const mLong = (m: string) => say(`${m}-01`, { month: 'long', year: 'numeric' });
export const mShort = (m: string) => say(`${m}-01`, { month: 'short' });
export const when = (iso: string) => { const d = new Date(iso.replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00')); return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' }); };

export class ApiError extends Error { status: number; constructor(m: string, s: number) { super(m); this.status = s; } }
async function request(path: string, init: RequestInit): Promise<Response> {
  let r: Response;
  try { r = await fetch(`/api/planning/${path}`, { ...init, cache: 'no-store' }); } catch { throw new ApiError('No connection to the server. Check the network and try again.', 0); }
  if (r.redirected && new URL(r.url).pathname === '/login') throw new ApiError('Your session has ended. Sign in again.', 401);
  if (!r.ok) {
    const e = await r.json().catch(() => null) as { error?: string } | null;
    throw new ApiError(e?.error ?? `The server answered with an error (${r.status}). Try again.`, r.status);
  }
  return r;
}
export const get = async <T,>(path: string, signal?: AbortSignal): Promise<T> => (await request(path, { signal })).json();
export const send = async <T,>(path: string, body: unknown, method = 'POST'): Promise<T> =>
  (await request(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
export async function upload<T>(path: string, fields: Record<string, string | File>): Promise<T> {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return (await request(path, { method: 'POST', body: f })).json();
}
/** Fetches a file and hands it to the browser to save, so a refusal is shown on the page instead of being saved. */
export async function saveFile(path: string, body?: unknown): Promise<void> {
  const r = await request(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const url = URL.createObjectURL(await r.blob()), a = document.createElement('a');
  a.href = url;
  a.download = /filename="([^"]+)"/.exec(r.headers.get('Content-Disposition') ?? '')?.[1] ?? 'download';
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** A number box. It passes a number on, or null when emptied; text that isn't a number is marked and not passed on. */
export function Num({ value, onChange, label, unit, placeholder, min = 0, max, digits = 4, width, changed, disabled }: {
  value: number | null; onChange: (v: number | null) => void; label: string; unit?: string; placeholder?: string; min?: number; max?: number; digits?: number; width?: number; changed?: boolean; disabled?: boolean;
}) {
  const show = (v: number | null) => (v == null ? '' : String(Number(v.toFixed(digits))));
  const [text, setText] = useState(show(value)), last = useRef(value);
  useEffect(() => { if (value !== last.current) { last.current = value; setText(show(value)); } });
  const read = (s: string): number | null | undefined => {
    const t = s.replace(/,/g, '').trim();
    if (!t) return null;
    const n = /^-?(\d+\.?\d*|\.\d+)$/.test(t) ? Number(t) : NaN;
    return Number.isFinite(n) && n >= min && (max == null || n <= max) ? n : undefined;
  };
  const bad = read(text) === undefined;
  return (
    <span className={`eg-input pl-num${bad ? ' is-bad' : ''}${changed ? ' is-changed' : ''}`} style={width ? { width } : undefined}>
      <input value={text} inputMode="decimal" aria-label={label} aria-invalid={bad} placeholder={placeholder} disabled={disabled} title={bad ? `Enter a number${max != null ? ` from ${min} to ${fmt(max)}` : min === 0 ? ', 0 or more' : ''}` : undefined}
        onChange={(e) => { setText(e.target.value); const v = read(e.target.value); if (v !== undefined && v !== value) { last.current = v; onChange(v); } }}
        onBlur={() => setText(show(last.current))} />
      {unit ? <span className="pl-unit">{unit}</span> : null}
    </span>
  );
}

/** Runs one action at a time: a second press before the first is done does nothing. */
export function useOnce(): <T>(run: () => Promise<T>) => Promise<T | undefined> {
  const on = useRef(false);
  return useCallback(async (run) => { if (on.current) return undefined; on.current = true; try { return await run(); } finally { on.current = false; } }, []);
}

/** The width a chart may use, kept up to date. */
export function useWidth(least: number): [(n: HTMLDivElement | null) => void, number] {
  const [w, setW] = useState(least), ob = useRef<ResizeObserver | null>(null);
  const ref = useCallback((n: HTMLDivElement | null) => {
    ob.current?.disconnect();
    if (!n) return;
    ob.current = new ResizeObserver(([e]) => setW(Math.max(least, Math.floor(e!.contentRect.width))));
    ob.current.observe(n);
  }, [least]);
  return [ref, w];
}

export interface Tip { x: number; y: number; title: string; rows: [string, string][]; note?: string }
export const tipAt = (e: MouseEvent | { clientX: number; clientY: number }, title: string, rows: [string, string][], note?: string): Tip => ({ x: e.clientX, y: e.clientY, title, rows, note });
export function HoverCard({ tip }: { tip: Tip | null }) {
  if (!tip) return null;
  const w = 250, left = Math.max(8, Math.min(tip.x + 14, window.innerWidth - w - 8)), up = tip.y > window.innerHeight / 2;
  // drawn on the page itself: inside a frosted card (backdrop-filter) a fixed box is placed against the card, far from the mouse
  return createPortal(
    <div className={`ecv-hover${up ? ' ecv-hover--above' : ''}`} style={{ left, top: up ? tip.y - 12 : tip.y + 16, width: w }} role="presentation">
      <b className="ecv-hover__title">{tip.title}</b>
      <table className="ecv-hover__in"><tbody>{tip.rows.map(([a, b]) => <tr key={a}><td>{a}</td><td className="num">{b}</td></tr>)}</tbody></table>
      {tip.note ? <div className="ecv-hover__note">{tip.note}</div> : null}
    </div>, document.body);
}

/** A question in the page, with one action and Cancel. */
export function Ask({ children, verb, busy, onYes, onNo }: { children: ReactNode; verb: string; busy: boolean; onYes: () => void; onNo: () => void }) {
  return (
    <form className="pl-ask" onSubmit={(e: FormEvent) => { e.preventDefault(); if (!busy) onYes(); }}>
      {children}
      <span className="pl-row"><button className="eg-btn eg-btn--sm eg-btn--primary" disabled={busy}>{busy ? 'Working…' : verb}</button><button type="button" className="eg-btn eg-btn--sm eg-btn--ghost" onClick={onNo} disabled={busy}>Cancel</button></span>
    </form>
  );
}
export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal(); return () => d?.close(); }, []);
  return (
    <dialog ref={ref} className="pl-dialog" aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <div className="pl-stack"><h2 className="pl-h2">{title}</h2>{children}</div>
    </dialog>
  );
}
export function FilePick({ onFile, disabled }: { onFile: (f: File | null) => void; disabled?: boolean }) {
  return <label className="pl-field">File (Excel or CSV, up to 4 MB)<input type="file" className="pl-file" accept=".xlsx,.xlsm,.csv" disabled={disabled} onChange={(e) => onFile(e.target.files?.[0] ?? null)} /></label>;
}
export const Lines = ({ items, bad }: { items: string[]; bad?: boolean }) => <ul className={`pl-lines${bad ? ' is-bad' : ''}`}>{items.map((x, i) => <li key={i}>{x}</li>)}</ul>;
/** An axis top at or above x whose quarters are round numbers, and the decimals those quarters need. */
export const nice = (x: number) => { const p = 10 ** Math.floor(Math.log10(x)); return [1, 1.2, 1.6, 2, 2.4, 3.2, 4, 6, 8, 10].map((k) => k * p).find((k) => k >= x - 1e-12)!; };
export const tick = (max: number) => [0, 1, 2].find((d) => Math.abs((max / 4) * 10 ** d - Math.round((max / 4) * 10 ** d)) < 1e-6) ?? 2;
export function Seg<K extends string>({ label, value, options, onPick }: { label: string; value: K; options: readonly (readonly [K, string])[]; onPick: (k: K) => void }) {
  return <div className="eg-seg eg-seg--sm pl-seg" role="group" aria-label={label}>{options.map(([k, t]) => <button key={k} type="button" aria-pressed={k === value} onClick={() => onPick(k)}>{t}</button>)}</div>;
}
