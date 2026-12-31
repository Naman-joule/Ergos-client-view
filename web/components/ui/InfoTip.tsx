'use client';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * ⓘ that shows its working on hover, keyboard focus or a tap. The popover is fixed to the screen, not the page
 * layout, so a table's scroll box or a card's overflow can't clip it. It opens below the button, centred on it,
 * flips above when there's no room below, and is kept 8px inside the screen on every side; on a phone it takes
 * the screen's width. It is rendered at the end of <body> (a portal), as a fixed element inside a card with a
 * backdrop filter or transform would be placed against that card instead of the screen; React still treats it as
 * inside the ⓘ for hover and focus.
 */
export function InfoTip({ label, tone, clickOnly, children }: { label: string; tone?: 'accent' | 'folder' | 'alert'; clickOnly?: boolean; children: ReactNode }) {
  const id = useId();
  const wrap = useRef<HTMLSpanElement>(null);
  const tip = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; arrow: number; above: boolean } | null>(null);
  // a short grace period, so the pointer can cross the gap from the button into the popover
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const show = () => { if (timer.current) clearTimeout(timer.current); setOpen(true); };
  const hide = () => { if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(() => setOpen(false), 160); };
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const place = useCallback(() => {
    const b = wrap.current?.getBoundingClientRect();
    const t = tip.current;
    if (!b || !t) return;
    const m = 8, gap = 10;
    const vw = document.documentElement.clientWidth, vh = window.innerHeight;
    const w = t.offsetWidth, h = t.offsetHeight;
    const mid = b.left + b.width / 2;
    const left = Math.min(Math.max(mid - w / 2, m), Math.max(m, vw - w - m));
    const below = b.bottom + gap, above = b.top - gap - h;
    const up = below + h > vh - m && above >= m;
    const top = up ? above : Math.max(m, Math.min(below, vh - m - h));
    setPos({ top, left, arrow: Math.min(Math.max(mid - left, 14), w - 14), above: up });
  }, []);

  useLayoutEffect(() => { if (open) place(); else setPos(null); }, [open, place]);

  // one popover at a time: opening this one closes any other
  useEffect(() => {
    const other = (e: Event) => { if ((e as CustomEvent<string>).detail !== id) setOpen(false); };
    window.addEventListener('ecv-info-open', other);
    return () => window.removeEventListener('ecv-info-open', other);
  }, [id]);
  useEffect(() => { if (open) window.dispatchEvent(new CustomEvent('ecv-info-open', { detail: id })); }, [open, id]);

  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => { const t = e.target as Node; if (!wrap.current?.contains(t) && !tip.current?.contains(t)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', key);
    };
  }, [open, place]);

  return (
    <span ref={wrap} className={'ecv-info' + (tone ? ` ecv-info--${tone}` : '')}
      onMouseEnter={clickOnly ? undefined : show} onMouseLeave={clickOnly ? undefined : hide}
      onFocus={clickOnly ? undefined : show} onBlur={(e) => { const t = e.relatedTarget as Node | null; if (!wrap.current?.contains(t) && !tip.current?.contains(t)) setOpen(false); }}>
      <button type="button" className="ecv-info__btn" aria-label={label} aria-expanded={open} aria-describedby={open ? id : undefined}
        onClick={() => (clickOnly ? setOpen((o) => !o) : setOpen(true))}>
        {tone === 'alert'
          ? <svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true">
              <path d="M12 2.6 22.4 20.6H1.6Z" fill="#facc15" stroke="#111" strokeWidth="1.8" strokeLinejoin="round" />
              <rect x="10.8" y="8" width="2.4" height="7.4" rx="1.2" fill="#111" />
              <circle cx="12" cy="18.1" r="1.45" fill="#111" />
            </svg>
          : <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M12 11v7M12 6.5v.5" /></svg>}
      </button>
      {open ? createPortal(
        <span ref={tip} id={id} role="tooltip" className={'ecv-info__tip' + (pos?.above ? ' is-above' : '')}
          style={pos ? { top: pos.top, left: pos.left, ['--arrow' as string]: `${pos.arrow}px` } : { visibility: 'hidden', top: 0, left: 0 }}>
          {children}
        </span>, document.body,
      ) : null}
    </span>
  );
}
