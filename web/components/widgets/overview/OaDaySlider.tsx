import type { CSSProperties } from 'react';
import { monthLabel } from '@/lib/bill-month';
import { showDayTick } from '@/lib/oa-timeline';

/** 'YYYY-MM-DD' as '3 December 2026'. */
export const dayLabel = (d: string) => `${Number(d.slice(8, 10))} ${monthLabel(d.slice(0, 7))}`;

/**
 * A slider over the days of the current month so far, under the bucket. Each step shows the month to date as it stood
 * on that day; the last day is today, which is the month as it stands.
 */
export function OaDaySlider({ days, index, onIndex }: {
  days: string[]; index: number; onIndex: (i: number) => void;
}) {
  const last = days.length - 1;
  const day = days[index] ?? days[last] ?? '';
  return (
    <div className="ecv-ov-tl ecv-ov-tl--day">
      <div className="ecv-ov-tl__head">
        <button type="button" className="eg-btn eg-btn--sm" aria-label="Earlier day"
          onClick={() => onIndex(index - 1)} disabled={index <= 0}>‹</button>
        <b aria-live="polite">{dayLabel(day)}</b>
        <span className="ecv-ov-tl__oa">{index === last ? 'today · the month as it stands' : 'month to date as of this day'}</span>
        <button type="button" className="eg-btn eg-btn--sm" aria-label="Later day"
          onClick={() => onIndex(index + 1)} disabled={index >= last}>›</button>
      </div>
      <div className="ecv-ov-tl__track">
        <input type="range" className="ecv-ov-tl__range" min={0} max={last} step={1} value={index}
          aria-label="Day of the month" aria-valuetext={dayLabel(day)}
          onChange={(e) => onIndex(Number(e.target.value))} />
        <ol className="ecv-ov-tl__ticks" aria-hidden="true">
          {days.map((d, i) => (
            <li key={d} className={i === index ? 'ecv-ov-tl__tick ecv-ov-tl__tick--on' : 'ecv-ov-tl__tick'}
              style={{ '--p': last ? i / last : 0 } as CSSProperties}>
              {showDayTick(days.length, i) ? <span>{Number(d.slice(8, 10))}</span> : null}
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
