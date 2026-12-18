'use client';

// The hover on the recalculated bill: point at a figure and a card shows how it is worked out, each value the
// calculation takes (named, with its unit) and the result, and how that compares with the bill. The figures carry
// their calculation in a data-calc attribute (JSON, see CalcHoverData); one card follows the pointer for the whole
// table, so the page stays a server component apart from this wrapper. The card is portalled to <body>: the bill
// card's frosted glass (backdrop-filter) and container queries would otherwise pin a fixed element to the card, so it
// would land in the wrong place and be cut off.

import { useCallback, useEffect, useRef, useState, type FocusEvent, type MouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { Working } from '@/lib/bill-calc';

export interface CalcHoverData {
  title: string;
  w?: Working;
  /** the rule in words, when there is no worked calculation */
  rule?: string;
  /** how the result compares with the bill: ok = agrees */
  bill?: { text: string; ok: boolean };
}

interface Shown { data: CalcHoverData; x: number; y: number; below: boolean }

const W = 360;

export function CalcHover({ children }: { children: ReactNode }) {
  const [shown, setShown] = useState<Shown | null>(null);
  const cur = useRef<Element | null>(null);

  const open = useCallback((target: EventTarget | null, pointerX?: number) => {
    const el = target instanceof Element ? target.closest('[data-calc]') : null;
    if (el === cur.current) return;
    cur.current = el;
    if (!el) { setShown(null); return; }
    let data: CalcHoverData;
    try { data = JSON.parse(el.getAttribute('data-calc') ?? ''); } catch { setShown(null); return; }
    const r = el.getBoundingClientRect();
    const below = r.bottom + 260 < window.innerHeight || r.top < 260;
    // a wide target (a whole bill-details row) gets the card at the pointer, a figure gets it centred under it
    const mid = r.width > W && pointerX != null ? pointerX : r.left + r.width / 2;
    const x = Math.max(8, Math.min(window.innerWidth - W - 8, mid - W / 2));
    setShown({ data, x, below, y: below ? r.bottom + 6 : r.top - 6 });
  }, []);
  const close = useCallback(() => { cur.current = null; setShown(null); }, []);
  // the card is placed once, against the window: any scroll (the page, or the table sideways) takes it away
  useEffect(() => {
    if (!shown) return;
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => { window.removeEventListener('scroll', close, true); window.removeEventListener('resize', close); };
  }, [shown, close]);

  return (
    <div
      onMouseOver={(e: MouseEvent) => open(e.target, e.clientX)}
      onMouseLeave={close}
      onFocus={(e: FocusEvent) => open(e.target)}
      onBlur={close}
    >
      {children}
      {shown && typeof document !== 'undefined' ? createPortal(
        <div
          className={`ecv-hover${shown.below ? '' : ' ecv-hover--above'}`}
          style={{ left: shown.x, top: shown.y, width: W }}
          role="tooltip"
        >
          <b className="ecv-hover__title">{shown.data.title}</b>
          {shown.data.w ? (
            <>
              <div className="ecv-hover__expr">{shown.data.w.expr}</div>
              {shown.data.w.inputs.length ? (
                <table className="ecv-hover__in">
                  <tbody>
                    {shown.data.w.inputs.map((i, k) => <tr key={k}><td>{i.name}</td><td className="num">{i.value}</td></tr>)}
                  </tbody>
                </table>
              ) : null}
              <div className="ecv-hover__res"><span>Result</span><b className="num">{shown.data.w.result}</b></div>
              {shown.data.w.note ? <div className="ecv-hover__note">{shown.data.w.note}</div> : null}
            </>
          ) : shown.data.rule ? <div className="ecv-hover__expr">{shown.data.rule}</div> : null}
          {shown.data.bill ? (
            <div className={`ecv-hover__bill${shown.data.bill.ok ? ' ecv-hover__bill--ok' : ' ecv-hover__bill--bad'}`}>{shown.data.bill.text}</div>
          ) : null}
        </div>,
        document.body,
      ) : null}
    </div>
  );
}
