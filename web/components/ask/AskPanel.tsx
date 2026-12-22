'use client';
import { useEffect, useRef, useState, type PointerEvent as RPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '@/components/ui/Icon';
import { ResultView } from './ResultView';
import { useSpeech } from './useSpeech';
import {
  ask, feedback, loadHistory, loadPast, newConversation, openConversation, restore, setOpen, setScope, setView, stop, useAsk,
  type Stage,
} from './store';

const STAGE: Record<Stage, string> = {
  sending: 'Sending…', routing: 'Reading the question…', writing_sql: 'Writing the query…',
  running: 'Running it on your data…', summarising: 'Summarising…',
};
const EXAMPLES = [
  'Total consumption per plant last month',
  'Daily peak demand for the last 30 days',
  'Average IEX price by hour yesterday',
  'Which plant had the highest consumption this week?',
];
const WIDTH_KEY = 'ecv_ask_w';
const MIN_W = 360;
const maxW = () => Math.max(MIN_W, Math.min(1000, Math.round(window.innerWidth * 0.62)));

/** The summary model writes plain text; **bold** is the only markup it may use. */
function richText(s: string): ReactNode[] {
  return s.split(/(\*\*[^*]+\*\*)/g).map((p, i) => (p.startsWith('**') && p.endsWith('**') ? <b key={i}>{p.slice(2, -2)}</b> : p));
}

function ago(iso: string): string {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 48 * 60) return `${Math.round(m / 60)} h ago`;
  return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

/**
 * Top-bar button that opens Ask Ergos as a side panel. Wide screens: the panel docks on the right and the page
 * makes room for it (drag its left edge to resize). Tablets: it slides over the page. Phones: full screen.
 */
export function AskLauncher() {
  const s = useAsk();
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); restore(); }, []);

  // page layout follows the panel: html.ecv-ask-open docks it (CSS decides per screen size)
  useEffect(() => {
    document.documentElement.classList.toggle('ecv-ask-open', s.open);
    return () => document.documentElement.classList.remove('ecv-ask-open');
  }, [s.open]);
  useEffect(() => {
    const w = Number(localStorage.getItem(WIDTH_KEY));
    if (w >= MIN_W) document.documentElement.style.setProperty('--ecv-ask-w', `${Math.min(w, maxW())}px`);
  }, []);

  return (
    <>
      <button type="button" className={`eg-icon-btn eg-icon-btn--sm ecv-ask-launch${s.open ? ' is-on' : ''}`}
        aria-label={s.open ? 'Close Ask Ergos' : 'Ask Ergos'} title="Ask Ergos" aria-expanded={s.open} aria-controls="ecv-ask-panel"
        onClick={() => setOpen(!s.open)}>
        <Icon name="sparkle" size={18} />
        {s.busy && !s.open ? <span className="ecv-ask-launch__dot" aria-hidden="true" /> : null}
      </button>
      {mounted ? createPortal(<Panel />, document.body) : null}
    </>
  );
}

function Panel() {
  const s = useAsk();
  const [question, setQuestion] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);

  useEffect(() => { if (s.open) setTimeout(() => box.current?.focus(), 60); }, [s.open]);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [s.turns.length, s.view]);
  useEffect(() => {
    if (!s.open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [s.open]);

  // voice: what is said is added after whatever was already typed; the user still presses send
  const typed = useRef('');
  const speech = useSpeech((text) => setQuestion(typed.current ? `${typed.current} ${text}` : text));
  const toggleMic = () => {
    if (speech.listening) { speech.stop(); return; }
    typed.current = question.trim();
    speech.start();
    box.current?.focus();
  };
  useEffect(() => { if (!s.open) speech.stop(); }, [s.open]);   // eslint-disable-line react-hooks/exhaustive-deps

  const send = () => { if (speech.listening) speech.stop(); const q = question; setQuestion(''); void ask(q); };

  // drag the left edge to resize (wide screens)
  const startResize = (e: RPointerEvent) => {
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    document.documentElement.classList.add('ecv-ask-resizing');
    const move = (ev: PointerEvent) => {
      const w = Math.max(MIN_W, Math.min(maxW(), window.innerWidth - ev.clientX - 16));
      document.documentElement.style.setProperty('--ecv-ask-w', `${w}px`);
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      document.documentElement.classList.remove('ecv-ask-resizing');
      const w = parseInt(getComputedStyle(document.documentElement).getPropertyValue('--ecv-ask-w'), 10);
      if (w) localStorage.setItem(WIDTH_KEY, String(w));
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up, { once: true });
    el.addEventListener('pointercancel', up, { once: true });
  };

  return (
    <>
      <div className="ecv-ask-backdrop" hidden={!s.open} onClick={() => setOpen(false)} />
      <aside id="ecv-ask-panel" ref={panel} className={`ecv-ask-panel${s.open ? ' is-open' : ''}`} aria-label="Ask Ergos"
        aria-hidden={!s.open} inert={!s.open}>
        <div className="ecv-ask-panel__grip" onPointerDown={startResize} role="separator" aria-orientation="vertical" aria-label="Resize" />
        <header className="ecv-ask-panel__head">
          <b className="ecv-ask-panel__title"><Icon name="sparkle" size={17} />Ask <span>Ergos</span></b>
          <div className="ecv-ask-panel__tools">
            <button type="button" className="eg-icon-btn eg-icon-btn--sm" aria-pressed={s.view === 'history'} title="Recent conversations"
              aria-label="Recent conversations" onClick={() => setView(s.view === 'history' ? 'chat' : 'history')}>
              <Icon name="clock" size={17} />
            </button>
            <button type="button" className="eg-icon-btn eg-icon-btn--sm" title="New conversation" aria-label="New conversation"
              onClick={() => { newConversation(); box.current?.focus(); }}>
              <Icon name="plus" size={17} />
            </button>
            <button type="button" className="eg-icon-btn eg-icon-btn--sm" title="Close" aria-label="Close Ask Ergos" onClick={() => setOpen(false)}>
              <Icon name="close" size={17} />
            </button>
          </div>
        </header>

        <div className="ecv-ask-panel__body" aria-live="polite">
          {!s.configured ? <div className="ecv-notice ecv-notice--warning">Ask Ergos isn’t connected on this server yet (NL_SERVICE_URL and NL_SERVICE_SECRET).</div> : null}
          {s.view === 'history' ? (
            <nav className="ecv-ask-history" aria-label="Recent conversations">
              <div className="eg-overline">Recent</div>
              {s.history === null ? <p className="eg-muted">Loading…</p> : s.history.length === 0 ? <p className="eg-muted">No conversations yet.</p> : (
                <ul>
                  {s.history.map((c) => (
                    <li key={c.id}>
                      <button type="button" aria-current={c.id === s.conversationId ? 'true' : undefined} disabled={s.busy}
                        onClick={() => void openConversation(c.id)}>
                        <span>{c.title || 'Untitled'}</span><small>{ago(c.updated_at)}</small>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <button type="button" className="eg-btn eg-btn--ghost eg-btn--sm" onClick={() => void loadHistory()}>Refresh</button>
            </nav>
          ) : s.turns.length === 0 ? (
            <div className="ecv-ask-welcome">
              <span className="ecv-ask-welcome__icon" aria-hidden="true"><Icon name="sparkle" size={22} /></span>
              <h2>Ask about your energy data</h2>
              <p className="eg-muted">Consumption, demand, IEX prices and trades for the plants you can see. Answers come with a chart, the data and the query behind it. Ask a follow-up to refine one.</p>
              <div className="ecv-ask-welcome__examples">
                {EXAMPLES.map((x) => <button key={x} type="button" className="eg-chip" disabled={s.busy} onClick={() => void ask(x)}>{x}</button>)}
              </div>
            </div>
          ) : (
            <div className="ecv-ask-thread">
              {s.turns.map((t) => (
                <article key={t.key} className="ecv-ask-turn">
                  <p className="ecv-ask-turn__q">{t.question}</p>
                  {t.stage ? <p className="ecv-ask-turn__stage" role="status"><span className="ecv-ask-pulse" aria-hidden="true" />{STAGE[t.stage]}</p> : null}
                  {t.answer ? <p className="ecv-ask-turn__a">{richText(t.answer)}</p> : null}
                  {t.summary ? <p className="ecv-ask-turn__a">{richText(t.summary)}</p> : null}
                  {t.result ? <ResultView r={t.result} /> : null}
                  {t.past && !t.result ? (
                    <div className="ecv-ask-turn__row">
                      {t.past.loading ? (
                        <span className="ecv-ask-turn__stage"><span className="ecv-ask-pulse" aria-hidden="true" />Loading the data…</span>
                      ) : (
                        <>
                          <span className="eg-muted">{t.past.error ?? 'The data for this answer wasn’t saved.'}</span>
                          <button type="button" className="eg-btn eg-btn--sm" onClick={() => void loadPast(t)}>Load data</button>
                        </>
                      )}
                    </div>
                  ) : null}
                  {t.error ? <div className="ecv-notice ecv-notice--negative" role="alert">{t.error}</div> : null}
                  {t.messageId && !t.stage && !t.error ? (
                    <div className="ecv-ask-turn__row ecv-ask-turn__feedback">
                      <span className="eg-muted">Was this right?</span>
                      <button type="button" className="eg-btn eg-btn--ghost eg-btn--sm" aria-pressed={t.feedback === 1} onClick={() => void feedback(t, 1)}>Yes</button>
                      <button type="button" className="eg-btn eg-btn--ghost eg-btn--sm" aria-pressed={t.feedback === -1} onClick={() => void feedback(t, -1)}>No</button>
                    </div>
                  ) : null}
                </article>
              ))}
              <div ref={end} />
            </div>
          )}
        </div>

        <form className="ecv-ask-composer" onSubmit={(e) => { e.preventDefault(); send(); }}>
          <textarea ref={box} rows={2} maxLength={1000} value={question} aria-label="Question"
            placeholder={s.conversationId ? 'Ask a follow-up, e.g. “same but by week”' : 'Ask a question about your plants'}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} />
          <div className="ecv-ask-composer__bar">
            <select value={s.scope ?? ''} onChange={(e) => setScope(e.target.value)} disabled={s.busy || !s.groups} aria-label="Plants">
              <option value="">All my plants</option>
              {(s.groups ?? []).map((g) => (
                <optgroup key={g.id} label={g.name}>
                  {(s.groups!.length > 1 || g.plants.length > 1) ? <option value={`c${g.id}`}>All of {g.name}</option> : null}
                  {g.plants.map((p) => <option key={p.id} value={`p${p.id}`}>{p.name}</option>)}
                </optgroup>
              ))}
            </select>
            <span className="ecv-ask-composer__actions">
            {speech.supported ? (
              <button type="button" className={`eg-btn eg-btn--ghost eg-btn--sm ecv-ask-mic${speech.listening ? ' is-on' : ''}`}
                onClick={toggleMic} aria-pressed={speech.listening}
                aria-label={speech.listening ? 'Stop dictation' : 'Speak your question'} title={speech.listening ? 'Stop dictation' : 'Speak your question'}>
                <Icon name="mic" size={16} />
              </button>
            ) : null}
            {s.busy ? (
              <button type="button" className="eg-btn eg-btn--sm" onClick={stop}><Icon name="stop" size={15} />Stop</button>
            ) : (
              <button type="submit" className="eg-btn eg-btn--primary eg-btn--sm ecv-ask-composer__send" disabled={question.trim().length < 2} aria-label="Ask">
                <Icon name="arrow-up" size={16} />
              </button>
            )}
            </span>
          </div>
          {speech.listening ? <p className="ecv-ask-composer__hint" role="status"><span className="ecv-ask-pulse" aria-hidden="true" />Listening… speak, then press send</p> : null}
          {speech.error ? <p className="ecv-ask-composer__hint ecv-ask-composer__hint--error" role="alert">{speech.error}</p> : null}
        </form>
      </aside>
    </>
  );
}
