'use client';
import {
  Children, Fragment, cloneElement, isValidElement, useCallback, useEffect, useRef, useState,
  type HTMLAttributes, type KeyboardEvent, type ReactElement, type ReactNode,
} from 'react';

// Port of ErgOS.folder(): cuts the front into the folder shape and keeps it shaped on resize.
// The edge SVG is rendered by React; __egShaped tells harmony.js's auto-mount to leave it alone.
function folderPath(w: number, h: number, tw: number, dip: number, r: number, run: number): string {
  const y = dip;
  return `M0,${r}Q0,0 ${r},0` +
    `L${tw - run * 0.15},0` +
    `C${tw + run * 0.35},0 ${tw + run * 0.35},${y} ${tw + run},${y}` +
    `L${w - r},${y}Q${w},${y} ${w},${y + r}` +
    `L${w},${h - r}Q${w},${h} ${w - r},${h}` +
    `L${r},${h}Q0,${h} 0,${h - r}Z`;
}

// harmony.css places the sheets by nth-child: the lifted copy of one takes the same left edge
const SHEET_LEFT = ['0', '25%', '54%'];

/** The sheets as a list: usually a fragment (as written, or as an array once it has crossed from a server component) */
function sheetList(sheets: ReactNode): ReactElement<SheetProps>[] {
  const inner = isValidElement<{ children?: ReactNode }>(sheets) && sheets.type === Fragment ? sheets.props.children : sheets;
  return Children.toArray(inner).filter((c): c is ReactElement<SheetProps> => isValidElement(c));
}

export function Folder({ sheets, corner, children }: { sheets?: ReactNode; /** drawn over the card's top-right corner, outside the clipped front */ corner?: ReactNode; children: ReactNode }) {
  const [shape, setShape] = useState<{ d: string; w: number; h: number } | null>(null);
  const observer = useRef<ResizeObserver | null>(null);
  // with two or more sheets each can be clicked: it rises in front of the folder, fully readable, until clicked again,
  // another is picked, Esc is pressed or the click lands elsewhere
  const list = sheets ? sheetList(sheets) : [];
  const clickable = list.length >= 2;
  const [up, setUp] = useState<number | null>(null);
  const sheetsRef = useRef<HTMLDivElement>(null);
  const liftedRef = useRef<HTMLDivElement>(null);
  const shown = up != null && up < list.length ? up : null;

  useEffect(() => {
    if (shown == null) return;
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') setUp(null); };
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!sheetsRef.current?.contains(t) && !liftedRef.current?.contains(t)) setUp(null);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown);
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('pointerdown', onDown); };
  }, [shown]);

  const toggle = (i: number) => setUp((u) => (u === i ? null : i));
  const keys = (i: number) => (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(i); }
  };
  const asButton = (i: number, extra?: string): SheetProps => ({
    role: 'button', tabIndex: 0, 'aria-pressed': shown === i,
    className: `is-clickable${extra ? ` ${extra}` : ''}`,
    onClick: () => toggle(i), onKeyDown: keys(i),
  });

  const front = useCallback((el: HTMLDivElement | null) => {
    observer.current?.disconnect();
    if (!el) return;
    (el as HTMLDivElement & { __egShaped?: boolean }).__egShaped = true;
    const run = () => {
      const w = el.offsetWidth, h = el.offsetHeight;
      if (!w || !h) return;
      const cs = getComputedStyle(el);
      const dip = parseFloat(cs.getPropertyValue('--folder-dip')) || 56;
      const ratio = parseFloat(cs.getPropertyValue('--folder-tab')) || 0.42;
      const r = Math.min(36, h / 4);
      const rn = Math.min(130, Math.max(70, w * 0.11));
      const tw = Math.max(170, Math.min(w - rn - r - 20, w * ratio));
      const d = folderPath(w, h, tw, dip, r, rn);
      el.style.clipPath = `path('${d}')`;
      el.style.setProperty('-webkit-clip-path', `path('${d}')`);
      el.classList.add('is-shaped');
      setShape((s) => (s && s.d === d ? s : { d, w, h }));
    };
    run();
    observer.current = new ResizeObserver(() => requestAnimationFrame(run));
    observer.current.observe(el);
  }, []);

  return (
    <div className="eg-folder">
      <div className="eg-folder__back" />
      {sheets && clickable ? (
        <>
          <div className="eg-folder__sheets" ref={sheetsRef}>
            {list.map((el, i) => cloneElement(el, { ...asButton(i, shown === i ? 'is-raised' : undefined), key: el.key ?? i }))}
          </div>
          {shown != null ? (
            <div className="eg-folder__sheets is-lifted" ref={liftedRef}>
              {cloneElement(list[shown]!, { ...asButton(shown), key: `lifted-${shown}`, style: { left: SHEET_LEFT[shown] ?? '54%' } })}
            </div>
          ) : null}
        </>
      ) : sheets ? <div className="eg-folder__sheets" aria-hidden="true">{sheets}</div> : null}
      {corner}
      <div className="eg-folder__front" ref={front}>
        <svg className="eg-folder__edge" aria-hidden="true" viewBox={shape ? `0 0 ${shape.w} ${shape.h}` : undefined}
          width={shape?.w} height={shape?.h}>
          {shape ? <path className="eg-folder__edge-line" d={shape.d} /> : null}
        </svg>
        {children}
      </div>
    </div>
  );
}

type SheetProps = Omit<HTMLAttributes<HTMLDivElement>, 'children'> & { kicker?: ReactNode; children?: ReactNode };

/** One sheet behind the folder. The Folder adds the click props when it has two or more. */
export function Sheet({ kicker, children, className, ...rest }: SheetProps) {
  return <div {...rest} className={className ? `eg-sheet ${className}` : 'eg-sheet'}><div className="eg-sheet__kicker">{kicker}</div>{children}</div>;
}
