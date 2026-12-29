'use client';

import { useEffect, useMemo, useState } from 'react';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { addMonths, monthLabel } from '@/lib/bill-month';
import { monthEnd } from '@/lib/month-period';
import { dayPoints } from '@/lib/oa-timeline';
import type { OaSeries } from '@/lib/oa-series';
import { groupStep, type GroupBucketsData } from '@/lib/group-overview';
import { OaBuckets } from './OaBuckets';
import { OaBankingStrip } from './OaBankingStrip';
import { OaDaySlider, dayLabel, dayPointsOf } from './OaDaySlider';

/**
 * The group Overview's OA buckets: the plant Overview's bucket card (OaBuckets) with every plant's buckets added up,
 * window by window. The day slider works as it does for one plant: one request brings every plant's series, and each
 * step is each plant's step (oaSeriesStep) added up, here in the browser.
 */
export function GroupBucketsPanel({ plantIds, current, today, initial, plantCount }: {
  plantIds: number[];
  /** the month the Overview shows, 'YYYY-MM' */
  current: string;
  /** today, 'YYYY-MM-DD' (IST) */
  today: string;
  /** the group at the view's opening step (today, or the month's last day), from the server */
  initial: GroupBucketsData | null;
  /** plants in the group, with or without OA figures */
  plantCount: number;
}) {
  const isCurrent = current === today.slice(0, 7);
  const isFuture = current > today.slice(0, 7);
  const endOfMonth = monthEnd(current);
  const anchorDay = isCurrent ? today : endOfMonth;
  const points = useMemo(() => dayPointsOf(dayPoints(`${current}-01`), today, null), [current, today]);
  const last = points.length - 1;
  const anchorIdx = Math.max(0, points.findIndex((p) => p.key === `day=${anchorDay}`));
  const [index, setIndex] = useState(anchorIdx);
  const [back, setBack] = useState(false);
  const move = (i: number) => {
    const j = Math.min(last, Math.max(0, i));
    setBack(j < index);
    setIndex(j);
  };
  const point = points[index] ?? points[0]!;
  const key = point.key;
  const isStart = key.startsWith('start=');
  const day = key.startsWith('day=') ? key.slice(4) : null;

  const [series, setSeries] = useState<(OaSeries | null)[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ids = plantIds.join(',');
  useEffect(() => {
    const ctl = new AbortController();
    setSeries(null);
    setError(null);
    setIndex(anchorIdx);
    fetch(`/api/oa-buckets?plants=${ids}&series=1${isCurrent ? '' : `&month=${current}`}`, { signal: ctl.signal, cache: 'no-store' })
      .then((res) => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.json() as Promise<{ series: (OaSeries | null)[] }>; })
      .then((r) => { if (!ctl.signal.aborted) setSeries(r.series); })
      .catch(() => { if (!ctl.signal.aborted) setError('Could not load the timeline. Reload the page to try again.'); });
    return () => ctl.abort();
  }, [ids, current, isCurrent, anchorIdx]);

  // one steady height scale over the month: its last day's figures
  const scale = useMemo(() => {
    if (!series) return null;
    const full = groupStep(series, `day=${endOfMonth}`);
    return full && full.buckets.length ? {
      storedKwh: Math.max(...full.buckets.map((b) => b.deliveredKwh)),
      demandKwh: Math.max(...full.buckets.map((b) => b.demandKwh)),
    } : null;
  }, [series, endOfMonth]);

  const shown: GroupBucketsData | null = series ? groupStep(series, key) : key === `day=${anchorDay}` ? initial : null;
  const loading = !series && !error;
  const oa = addMonths(current, -1);
  const left = plantCount - (shown?.plants ?? initial?.plants ?? plantCount);
  const title = isStart
    ? `Start of ${monthLabel(current)}: ${monthLabel(oa)} OA stored, all plants`
    : `Consumption to ${dayLabel(day!)}: ${monthLabel(oa)} OA energy used · all plants`;
  const sub = shown ? (
    <>{isStart
      ? <>All of {monthLabel(oa)}’s IEX and solar for the group, before consumption begins. </>
      : shown.projected
        ? <>{isFuture ? 'Projected' : `Metered to ${dayLabel(today)}, then projected`} at the daily average to {dayLabel(day!)}. </>
        : <>Month to date through {dayLabel(day!)}. </>}
      Each plant’s buckets added up window by window: a plant’s unused OA never covers another plant’s grid. IEX first; the grid covers the rest · plant meters
      {shown.source === 'forecast' ? ' · forecast where UPSLDC’s account isn’t in yet' : ''}
      {left > 0 ? <> · <Chip tone="warning">{left} plant{left === 1 ? '' : 's'} without OA figures left out</Chip></> : null}
      {shown.mixedWindows ? <> · <Chip tone="warning">Plants have different ToD windows: each is kept apart</Chip></> : null}
      {shown.days.partial ? <> · <Chip tone="warning">{isFuture ? 'Projected' : `Provisional${shown.days.to ? ` · to ${dayLabel(shown.days.to)}` : ''}`}</Chip></> : null}</>
  ) : loading ? 'Loading…' : error ? 'Timeline unavailable' : `Waiting for ${monthLabel(oa)}’s UPSLDC accounts`;

  return (
    <section id="oa-buckets" className="ecv-pd-anchor">
      <Card title={title} sub={sub}
        actions={<a className="eg-btn eg-btn--sm" href="#by-plant">By plant</a>}>
        <div className="ecv-ov-bk-wrap">
          {shown && shown.buckets.length
            ? <OaBuckets buckets={shown.buckets} total={shown.total} partial={shown.days.partial} source={shown.source === 'bill' ? 'meter' : shown.source}
              scale={scale} sources={null} costs={null} oaLabel={monthLabel(shown.oaMonth)}
              monthText={isStart ? `Start of ${monthLabel(current)}` : dayLabel(day!)} back={back}
              bankFrom={shown.banking?.fromMonth ? monthLabel(shown.banking.fromMonth) : null}
              bankTo={shown.banking?.outKnown ? monthLabel(addMonths(shown.consumptionMonth, 1)) : null}
              timeline={<OaDaySlider points={points} index={index} onIndex={move} />} />
            : <p className="eg-muted">{loading ? 'Loading…' : error ?? 'Nothing to show yet.'}</p>}
          {shown && shown.buckets.length
            ? <OaBankingStrip banking={shown.banking} month={shown.consumptionMonth} partial={shown.days.partial}
              projected={isFuture || !!shown.projected} unit="MWh" /> : null}
        </div>
        {shown && shown.buckets.length ? null : <OaDaySlider points={points} index={index} onIndex={move} />}
      </Card>
    </section>
  );
}
