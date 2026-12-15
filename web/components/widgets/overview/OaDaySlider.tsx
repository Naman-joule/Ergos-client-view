import type { CSSProperties } from 'react';
import { monthLabel } from '@/lib/bill-month';
import { showDayTick } from '@/lib/oa-timeline';

/** 'YYYY-MM-DD' as '3 December 2026'. */
export const dayLabel = (d: string) => `${Number(d.slice(8, 10))} ${monthLabel(d.slice(0, 7))}`;

/** One step of the timeline: a day so far, or the next month (its OA is the forecast). */
export type TimelinePoint = { key: string; text: string; tick: string | null; caption: string };

/**
 * The OA timeline under the bucket: the days of the current month so far, then next month as the last step. Each step
 * shows its figures: a day shows the month to date as it stood on that day, and next month its OA forecast.
 */
export function OaDaySlider({ points, index, onIndex }: {
  points: TimelinePoint[]; index: number; onIndex: (i: number) => void;
}) {
  const last = points.length - 1;
  const at = points[index] ?? points[last]!;
  return (
    <div className="ecv-ov-tl ecv-ov-tl--day">
      <div className="ecv-ov-tl__head">
        <button type="button" className="eg-btn eg-btn--sm" aria-label="Earlier"
          onClick={() => onIndex(index - 1)} disabled={index <= 0}>‹</button>
        <b aria-live="polite">{at.text}</b>
        <span className="ecv-ov-tl__oa">{at.caption}</span>
        <button type="button" className="eg-btn eg-btn--sm" aria-label="Later"
          onClick={() => onIndex(index + 1)} disabled={index >= last}>›</button>
      </div>
      <div className="ecv-ov-tl__track">
        <input type="range" className="ecv-ov-tl__range" min={0} max={last} step={1} value={index}
          aria-label="Timeline" aria-valuetext={at.text}
          onChange={(e) => onIndex(Number(e.target.value))} />
        <ol className="ecv-ov-tl__ticks" aria-hidden="true">
          {points.map((p, i) => (
            <li key={p.key} className={i === index ? 'ecv-ov-tl__tick ecv-ov-tl__tick--on' : 'ecv-ov-tl__tick'}
              style={{ '--p': last ? i / last : 0 } as CSSProperties}>
              {p.tick != null && showDayTick(points.length, i) ? <span>{p.tick}</span> : null}
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

/**
 * The days of the month, then next month, as timeline steps. Days after `today` show the figures as of today (no meter
 * data for them yet), so their caption says so.
 */
export function dayPointsOf(days: string[], today: string, monthForecast: string): TimelinePoint[] {
  const dayPts = days.map((d) => ({
    key: `day=${d}`,
    text: dayLabel(d),
    tick: String(Number(d.slice(8, 10))),
    caption: d === today ? 'today · the month as it stands'
      : d > today ? 'after today · projected at the month-to-date daily average'
      : 'month to date as of this day',
  }));
  return [...dayPts, {
    key: `month=${monthForecast}`,
    text: monthLabel(monthForecast),
    tick: monthLabel(monthForecast).split(' ')[0]!.slice(0, 3),
    caption: 'next month · OA from the forecast, consumption projected',
  }];
}
