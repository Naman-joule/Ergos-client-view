'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { Icon } from '@/components/ui/Icon';
import { addMonths, monthLabel } from '@/lib/bill-month';
import { dayPoints } from '@/lib/oa-timeline';
import { oaSeriesStep, type OaSeries } from '@/lib/oa-series';
import type { OaSources } from '@/lib/oa-buckets';
import type { OaBucketsData } from '@/lib/queries/settlement';
import { OaBuckets } from './OaBuckets';
import { OaDaySlider, dayLabel, dayPointsOf } from './OaDaySlider';

const dayMon = (d: string) => {
  const MON3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${Number(d.slice(8, 10))} ${MON3[Number(d.slice(5, 7)) - 1]}`;
};

/** The sources a plant has, in words: 'IEX and solar', 'IEX' or 'solar' (both when neither is known). */
const sourceWords = (s: OaSources | null) => {
  if (!s || (s.iex === s.solar)) return 'IEX and solar';
  return s.iex ? 'IEX' : 'solar';
};

/**
 * The Overview's OA buckets card. The timeline under the bucket runs over every day of the current month, then next
 * month. A day shows the month to date as it stood on that day: metered up to today, projected at the daily average
 * after it, so the OA stock drawn down as the slider moves forward. Next month shows its OA (this month's) from the
 * day-ahead forecast, with its consumption projected. The page opens on today (rendered on the server, `initial`).
 *
 * One request (?series=1) brings the whole timeline; every step is worked out here, so the slider never waits on the
 * server.
 */
export function OaBucketsPanel({ plantId, current, today, initial, sources, settlementHref }: {
  plantId: number;
  /** this month, 'YYYY-MM': the month the Overview counts as "so far" */
  current: string;
  /** today, 'YYYY-MM-DD' (IST): the metered days run up to it */
  today: string;
  /** the current month's buckets as of today (the server's figures), or null when there's no OA account */
  initial: OaBucketsData | null;
  /** the OA sources the plant has (IEX, solar, or both): the buckets draw only those */
  sources: OaSources | null;
  /** the ToD settlement link for the current month */
  settlementHref: string;
}) {
  const next = addMonths(current, 1);
  const days = dayPoints(today);
  const points = dayPointsOf(days, today, next);
  const last = points.length - 1;
  // the step shown: today, unless the slider has moved (the last step is next month)
  const [index, setIndex] = useState(() => Math.max(0, days.indexOf(today)));
  // moving back in time runs the pipes the other way: the flow reverses
  const [back, setBack] = useState(false);
  const move = (i: number) => {
    const j = Math.min(last, Math.max(0, i));
    setBack(j < index);
    setIndex(j);
  };
  const point = points[index] ?? points[0]!;
  const query = point.key;
  const isMonth = query.startsWith('month=');
  const day = isMonth ? null : query.slice(4);

  // the timeline's series, fetched once per plant: every step is worked out from it as the slider moves
  const [series, setSeries] = useState<OaSeries | null>(null);
  const [error, setError] = useState<string | null>(null);
  // today's figures from the server's render, until the series arrives
  const seed: OaBucketsData | null = initial ? { ...initial, day: today } : null;
  // the plant's height scale across every month: fetched once, so the buckets keep one scale as the slider moves
  const [scale, setScale] = useState<{ storedKwh: number; demandKwh: number } | null>(null);
  useEffect(() => {
    const ctl = new AbortController();
    setSeries(null);
    setError(null);
    fetch(`/api/oa-buckets?plant=${plantId}&series=1`, { signal: ctl.signal, cache: 'no-store' })
      .then((res) => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.json() as Promise<OaSeries>; })
      .then((s) => { if (!ctl.signal.aborted) setSeries(s); })
      .catch(() => { if (!ctl.signal.aborted) setError('Could not load the timeline. Reload the page to try again.'); });
    fetch(`/api/oa-buckets?plant=${plantId}&scale=1`, { signal: ctl.signal, cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((s) => { if (s && !ctl.signal.aborted) setScale(s); })
      .catch(() => {});                               // no shared scale: the buckets keep their own (still correct)
    return () => ctl.abort();
  }, [plantId]);

  // the figures for the step the slider shows: worked out from the series (today's from the server until it arrives)
  const shown: OaBucketsData | null = series ? oaSeriesStep(series, query) : (query === `day=${today}` ? seed : null);
  const loading = !series && !error;
  const oa = addMonths(isMonth ? next : current, -1);
  const title = isMonth
    ? `Consumption in ${monthLabel(next)}: ${monthLabel(current)} OA, from the forecast`
    : `Consumption to ${dayLabel(day!)}: ${monthLabel(oa)} OA energy used`;
  const sub = shown && isMonth ? (
    <>Next month’s OA stock is the day-ahead forecast for {monthLabel(current)}’s {sourceWords(sources)}. {shown.projected
      ? <>Its consumption is projected at {monthLabel(current)}’s daily average over {shown.projected.basisDays} days of meter data, so the stock is drawn down across the month.</>
      : <>There’s no meter data yet to project its consumption from.</>}</>
  ) : shown ? (
    <>{shown.projected
      ? <>Metered to {dayLabel(today)}, then projected at its daily average to {dayLabel(day!)} ({shown.projected.basisDays} days of meter data). </>
      : <>Month to date through {dayLabel(day!)}. </>}OA stock: all of {monthLabel(oa)}’s {sourceWords(sources)}, drawn down by each window’s use so far{sources?.iex && sources.solar ? ', IEX first' : ''}; the grid covers the rest · {shown.source === 'bill'
      ? `from DISCOM bill${shown.bill?.no ? ` ${shown.bill.no}` : ''}`
      : shown.source === 'forecast' ? 'day-ahead forecast' : 'plant meter'}{shown.days.partial
      ? <> · <Chip tone="warning">Provisional{shown.days.to ? ` · to ${dayMon(shown.days.to)}` : ''}</Chip></> : null}</>
  ) : loading ? `Loading…` : error ? 'Timeline unavailable' : `Waiting for ${monthLabel(oa)}’s UPSLDC account`;
  const onSlider = (i: number) => move(i);

  return (
    <section id="oa-buckets" className="ecv-pd-anchor">
      <Card title={title} sub={sub}
        actions={<Link className="eg-btn eg-btn--sm" href={settlementHref}>ToD settlement<Icon name="arrow-right" size={14} /></Link>}>
        <div className="ecv-ov-bk-wrap">
          {shown && shown.buckets.length
            ? <OaBuckets buckets={shown.buckets} total={shown.total} partial={shown.days.partial} source={shown.source} scale={scale} sources={sources}
                oaLabel={monthLabel(shown.oaMonth)} monthText={isMonth ? monthLabel(next) : dayLabel(day!)} back={back}
                timeline={<OaDaySlider points={points} index={index} onIndex={onSlider} />} />
            : <p className="eg-muted">{loading ? 'Loading…' : error ?? 'Nothing to show yet.'}</p>}
        </div>
        {/* without buckets for a step (still loading, or no figures), the timeline still shows so it can be moved */}
        {shown && shown.buckets.length ? null : <OaDaySlider points={points} index={index} onIndex={onSlider} />}
      </Card>
    </section>
  );
}
