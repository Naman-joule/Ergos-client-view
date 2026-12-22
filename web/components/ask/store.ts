'use client';
import { useSyncExternalStore } from 'react';
import { sseParser, type ConversationRow, type NlEvent, type NlResult, type StoredMessage } from '@/lib/nl';

// The Ask Ergos panel's state lives here, outside React, so it survives page navigation (every page renders its
// own Shell): an answer that is still streaming keeps streaming while the user moves between pages. The open flag,
// conversation and plant choice are also kept in sessionStorage, so a reload reopens where the user was.

export type Stage = 'sending' | 'routing' | 'writing_sql' | 'running' | 'summarising';
export interface Group { id: number; name: string; plants: { id: number; name: string }[] }
export interface Turn {
  key: string; question: string; stage: Stage | null;
  answer?: string; result?: NlResult; summary: string; error?: string;
  messageId?: number | null; feedback?: number | null;
  /** loaded from history without a saved result (answers from before results were kept): re-run on demand */
  past?: { rowCount: number | null; loading?: boolean; error?: string };
}
export interface AskState {
  open: boolean; view: 'chat' | 'history';
  turns: Turn[]; conversationId: number | null; busy: boolean;
  scope: string | null;                     // null until first chosen: then the page's plant, else all
  groups: Group[] | null; configured: boolean;
  history: ConversationRow[] | null;
}

const KEY = 'ecv_ask';
let state: AskState = {
  open: false, view: 'chat', turns: [], conversationId: null, busy: false, scope: null,
  groups: null, configured: true, history: null,
};
let restored = false;
let abort: AbortController | null = null;
let seq = 0;
const listeners = new Set<() => void>();

function set(patch: Partial<AskState> | ((s: AskState) => Partial<AskState>)) {
  state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) };
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ open: state.open, conversationId: state.conversationId, scope: state.scope }));
  } catch { /* private mode */ }
  listeners.forEach((l) => l());
}
const patchTurn = (key: string, f: (t: Turn) => Partial<Turn>) =>
  set((s) => ({ turns: s.turns.map((t) => (t.key === key ? { ...t, ...f(t) } : t)) }));

export function useAsk(): AskState {
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => listeners.delete(l); },
    () => state,
    () => state,
  );
}

/** Once per page load: reopen the panel and conversation from sessionStorage. */
export function restore() {
  if (restored) return;
  restored = true;
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Partial<AskState> | null;
    if (!saved) return;
    set({ scope: saved.scope ?? null });
    if (saved.conversationId) void openConversation(saved.conversationId);
    if (saved.open) setOpen(true);
  } catch { /* ignore */ }
}

export function setOpen(open: boolean) {
  set({ open });
  if (open && !state.groups) void loadScope();
  if (open && !state.history) void loadHistory();
}
export const setView = (view: AskState['view']) => { set({ view }); if (view === 'history') void loadHistory(); };
export const setScope = (scope: string) => set({ scope });

async function loadScope() {
  const r = await fetch('/api/nl/scope', { cache: 'no-store' }).catch(() => null);
  if (!r?.ok) return set({ groups: [] });
  const j = (await r.json()) as { configured: boolean; groups: Group[] };
  set({ groups: j.groups, configured: j.configured });
  if (state.scope === null) {
    // start on the plant the page is showing, if there is one
    const p = Number(new URLSearchParams(location.search).get('plant'));
    const known = j.groups.some((g) => g.plants.some((x) => x.id === p));
    set({ scope: known ? `p${p}` : '' });
  }
}

export async function loadHistory() {
  const r = await fetch('/api/nl/conversations', { cache: 'no-store' }).catch(() => null);
  const rows = r?.ok ? ((await r.json()) as ConversationRow[]) : [];
  set({ history: Array.isArray(rows) ? rows : [] });
}

export async function openConversation(id: number) {
  if (state.busy) return;
  const r = await fetch(`/api/nl/conversations/${id}`, { cache: 'no-store' }).catch(() => null);
  if (!r?.ok) { if (state.conversationId === id) set({ conversationId: null }); return; }
  const msgs = (await r.json()) as StoredMessage[];
  const turns: Turn[] = msgs.map((m) => {
    const data = m.has_data ?? !!m.sql;          // clients aren't sent the SQL, only whether a query ran
    const plain = !data && !m.error;             // help / out of scope / clarification: the reply is the answer
    const t: Turn = {
      key: `h${m.id}`, question: m.question, stage: null, messageId: m.id, feedback: m.feedback,
      answer: plain ? m.summary ?? undefined : undefined, summary: plain ? '' : m.summary ?? '',
      error: m.error ? 'This question could not be answered.' : undefined,
    };
    if (data && !m.error) {
      if (m.result) {
        t.result = {
          columns: m.result.columns, rows: m.result.rows, chart: m.chart, assumptions: m.assumptions ?? [],
          sql: m.sql, row_count: m.row_count ?? m.result.rows.length, cached: false,
          as_of: m.created_at, truncated: m.result.truncated,
        };
      } else {
        t.past = { rowCount: m.row_count };
      }
    }
    return t;
  });
  set({ conversationId: id, view: 'chat', turns });
  // older answers have no saved result: re-run their saved SQL (no AI call), newest few first
  for (const t of turns.filter((x) => x.past).slice(-5).reverse()) await loadPast(t);
}

/** Re-run a saved answer's query (no AI call) to show its data again. */
export async function loadPast(t: Turn) {
  if (!t.messageId) return;
  patchTurn(t.key, (x) => ({ past: { ...x.past!, loading: true, error: undefined } }));
  const r = await fetch(`/api/nl/messages/${t.messageId}/rerun`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scope: state.scope ?? '' }),
  }).catch(() => null);
  if (r?.ok) {
    const result = (await r.json()) as NlResult;
    patchTurn(t.key, () => ({ result: { ...result, as_of: new Date().toISOString() }, past: undefined }));
  } else {
    const msg = await r?.json().then((j: { error?: string }) => j.error).catch(() => null);
    patchTurn(t.key, (x) => ({ past: { ...x.past!, loading: false, error: msg || 'Could not load the data.' } }));
  }
}

export function newConversation() {
  abort?.abort();
  set({ turns: [], conversationId: null, view: 'chat' });
}

export const stop = () => abort?.abort();

export async function ask(q: string) {
  const text = q.trim();
  if (text.length < 2 || state.busy) return;
  const key = `t${++seq}`;
  set((s) => ({ turns: [...s.turns, { key, question: text, stage: 'sending', summary: '' }], busy: true, view: 'chat' }));
  const ctrl = new AbortController();
  abort = ctrl;
  let isNew = false;
  try {
    const res = await fetch('/api/nl/ask', {
      method: 'POST', signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: text, conversationId: state.conversationId, scope: state.scope ?? '' }),
    });
    if (!res.ok || !res.body) {
      const msg = await res.json().then((j: { error?: string }) => j.error).catch(() => null);
      patchTurn(key, () => ({ stage: null, error: msg || 'Ask Ergos could not answer. Please try again.' }));
      return;
    }
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    const parse = sseParser();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      for (const ev of parse(value)) {
        if (ev.event === 'conversation') { isNew = ev.data.conversation_id !== state.conversationId; set({ conversationId: ev.data.conversation_id }); }
        apply(key, ev);
      }
    }
    patchTurn(key, () => ({ stage: null }));
  } catch (e) {
    const stopped = (e as Error).name === 'AbortError';
    patchTurn(key, (t) => ({ stage: null, error: stopped ? (t.result || t.summary ? undefined : 'Stopped.') : 'The connection dropped. Please try again.' }));
  } finally {
    if (abort === ctrl) abort = null;
    set({ busy: false });
    if (isNew || state.history) void loadHistory();
  }
}

function apply(key: string, ev: NlEvent) {
  switch (ev.event) {
    case 'status': return patchTurn(key, () => ({ stage: ev.data.stage }));
    case 'answer': return patchTurn(key, () => ({ answer: ev.data.text }));
    case 'result': return patchTurn(key, () => ({ result: ev.data }));
    case 'summary': return patchTurn(key, (t) => ({ summary: t.summary + ev.data.text }));
    case 'error': return patchTurn(key, () => ({ error: ev.data.message }));
    case 'done': return patchTurn(key, () => ({ stage: null, messageId: ev.data.message_id }));
  }
}

export async function feedback(t: Turn, value: 1 | -1) {
  if (!t.messageId) return;
  const before = t.feedback ?? null;
  patchTurn(t.key, () => ({ feedback: value }));
  const r = await fetch('/api/nl/feedback', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messageId: t.messageId, value }),
  }).catch(() => null);
  if (!r?.ok) patchTurn(t.key, () => ({ feedback: before }));
}
