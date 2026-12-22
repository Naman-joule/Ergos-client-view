'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../../ui/Icon';
import { monthLabel } from '@/lib/bill-month';

export interface MonthOption {
  /** 'YYYY-MM' */
  month: string;
  /** an estimate from the meter: no DISCOM bill yet */
  estimated?: boolean;
  /** the bill was read but needs review */
  review?: boolean;
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * A month dropdown that opens a calendar: a year with arrows and its twelve months. Only the months in `options` can
 * be picked, since the page falls back to another month for one it doesn't have. Picking a month submits the form
 * with `name=YYYY-MM` (and the `params` as hidden fields), so the page loads that month.
 */
export function MonthCalendar({ name, value, options, params, label, action = '/billing#discom-bill' }: {
  name: string; value: string; options: MonthOption[]; params: Record<string, string | number>; label: string;
  /** where the picked month goes: the page the calendar sits on */
  action?: string;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const [year, setYear] = useState(() => Number(value.slice(0, 4)));
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLFormElement>(null);
  const panelId = useId();
  const byMonth = new Map(options.map((o) => [o.month, o]));
  const years = options.map((o) => Number(o.month.slice(0, 4)));
  const minYear = Math.min(...years, Number(value.slice(0, 4)));
  const maxYear = Math.max(...years, Number(value.slice(0, 4)));

  // close on a click outside, Escape, or a scroll or resize (the panel is fixed to the screen, so it would drift)
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!btn.current?.contains(t) && !panel.current?.contains(t)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    const close = () => setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [open]);

  const toggle = () => {
    if (open) { setOpen(false); return; }
    const r = btn.current!.getBoundingClientRect();
    const left = Math.max(8, Math.min(r.left, window.innerWidth - PANEL_W - 8));
    setPos({ top: r.bottom + 6, left });
    setYear(Number(value.slice(0, 4)));
    setOpen(true);
  };

  // rendered at the end of <body>: a card that clips its overflow would otherwise cut the panel off
  return (
    <div className="ecv-mcal">
      <button ref={btn} type="button" className="ecv-mcal__btn" aria-haspopup="dialog" aria-expanded={open} aria-controls={panelId}
        onClick={toggle}>
        <Icon name="calendar" size={14} />
        <span>{monthLabel(value)}</span>
        <Icon name="chevron-down" size={14} />
      </button>
      {open && pos ? createPortal(
        <form ref={panel} id={panelId} method="get" action={action} role="dialog" aria-label={label}
          className="ecv-mcal__panel" style={{ top: pos.top, left: pos.left, width: PANEL_W }}>
          {Object.entries(params).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
          <div className="ecv-mcal__year">
            <button type="button" className="ecv-mcal__nav" aria-label="Previous year" disabled={year <= minYear}
              onClick={() => setYear((y) => y - 1)}><Icon name="chevron-left" size={14} /></button>
            <b>{year}</b>
            <button type="button" className="ecv-mcal__nav" aria-label="Next year" disabled={year >= maxYear}
              onClick={() => setYear((y) => y + 1)}><Icon name="chevron-right" size={14} /></button>
          </div>
          <div className="ecv-mcal__grid">
            {MON.map((m, i) => {
              const ym = `${year}-${String(i + 1).padStart(2, '0')}`;
              const opt = byMonth.get(ym);
              const title = !opt ? 'No bill or meter data for this month'
                : opt.estimated ? 'Estimated: no DISCOM bill yet'
                : opt.review ? 'Needs review' : undefined;
              return (
                <button key={ym} type="submit" name={name} value={ym} disabled={!opt} title={title}
                  aria-pressed={ym === value} aria-label={`${m} ${year}`}
                  className={opt?.estimated ? 'ecv-mcal__est' : undefined}>
                  {m}{opt?.review ? ' ·!' : ''}
                </button>
              );
            })}
          </div>
          <p className="ecv-mcal__legend">Italic: estimated, no bill yet. Greyed: no data.</p>
        </form>,
        document.body,
      ) : null}
    </div>
  );
}

const PANEL_W = 248;
