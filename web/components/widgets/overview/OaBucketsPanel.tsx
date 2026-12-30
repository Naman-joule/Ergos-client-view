'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { Icon } from '@/components/ui/Icon';
import { addMonths, monthLabel } from '@/lib/bill-month';
import { monthEnd } from '@/lib/month-period';
import { dayPoints } from '@/lib/oa-timeline';
import { oaSeriesStep, type OaSeries } from '@/lib/oa-series';
import { unusedOaAlert } from '@/lib/oa-alert';
import type { OaCostsIn, OaSources } from '@/lib/oa-buckets';
import type { OaBucketsData } from '@/lib/queries/settlement';
import { OaBuckets } from './OaBuckets';
import { OaBankingStrip } from './OaBankingStrip';
import { OaDaySlider, dayLabel, dayPointsOf } from './OaDaySlider';
import { UnusedOaNotice } from './UnusedOaNotice';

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
 * The Overview's OA buckets card. For the current month, the timeline under the bucket runs over every day of the
 * month, then next month; for a past month, it runs over every day of that month up to its end. A day shows the month
 * to date as it stood on that day (metered up to today, projected at the daily average after it).
 *
 * One request (?series=1) brings the whole timeline; every step is worked out here, so the slider never waits on the
 * server.
 */
export function OaBucketsPanel({ plantId, current, today, initial, sources, settlementHref, costs }: {
  plantId: number;
  /** selected month, 'YYYY-MM': the month the Overview is showing */
  current: string;
  /** today, 'YYYY-MM-DD' (IST): the metered days run up to it */
  today: string;
  /** the selected month's buckets (as of today when current, or end of month when past), or null when there's no OA account */
  initial: OaBucketsData | null;
  /** the OA sources the plant has (IEX, solar, or both): the buckets draw only those */
  sources: OaSources | null;
  /** the ToD settlement link for the selected month */
  settlementHref: string;
  /** the selected month's realised figures the buckets price with (realised months); null when there are none */
  costs?: OaCostsIn | null;
}) {
  const isCurrent = current === today.slice(0, 7);
  const isFuture = current > today.slice(0, 7);
  const endOfMonth = monthEnd(current);
  const anchorDay = isCurrent ? today : endOfMonth;
  const next = addMonths(current, 1);
  const days = dayPoints(`${current}-01`);
  // the slider stops at the month's last day: next month is not a step of this month's timeline
  const points = dayPointsOf(days, today, null);
  const last = points.length - 1;
  const anchorIdx = Math.max(0, points.findIndex((p) => p.key === `day=${anchorDay}`));
  // the step shown: today (for current month) or last day of month (for past month), unless the slider has moved
  const [index, setIndex] = useState(anchorIdx);
  // moving back in time runs the pipes the other way: the flow reverses
  const [back, setBack] = useState(false);
  const move = (i: number) => {
    const j = Math.min(last, Math.max(0, i));
    setBack(j < index);
    setIndex(j);
  };
  const point = points[index] ?? points[0]!;
  const query = point.key;
  const isStart = query.startsWith('start=');
  const isMonth = query.startsWith('month=');
  const day = isMonth || isStart ? null : query.slice(4);

  // the timeline's series, fetched once per plant + month: every step is worked out from it as the slider moves
  const [series, setSeries] = useState<OaSeries | null>(null);
  const [error, setError] = useState<string | null>(null);
  // anchor day's figures from the server's render, until the series arrives
  const seed: OaBucketsData | null = initial ? { ...initial, day: anchorDay } : null;
  useEffect(() => {
    const ctl = new AbortController();
    setSeries(null);
    setError(null);
    setIndex(anchorIdx);
    const seriesUrl = isCurrent
      ? `/api/oa-buckets?plant=${plantId}&series=1`
      : `/api/oa-buckets?plant=${plantId}&series=1&month=${current}`;
    fetch(seriesUrl, { signal: ctl.signal, cache: 'no-store' })
      .then((res) => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.json() as Promise<OaSeries>; })
      .then((s) => { if (!ctl.signal.aborted) setSeries(s); })
      .catch(() => { if (!ctl.signal.aborted) setError('Could not load the timeline. Reload the page to try again.'); });
    return () => ctl.abort();
  }, [plantId, current, isCurrent, anchorIdx]);

  // Keep one steady scale across the selected month's slider (based on the month's own end-of-month peak,
  // not an unrelated historical year) so upper and lower buckets fill cleanly to the same MWh scale.
  const monthScale = (() => {
    if (isMonth || !series) return null;
    const full = oaSeriesStep(series, `day=${endOfMonth}`);
    if (!full || !full.buckets.length) return null;
    return {
      storedKwh: Math.max(...full.buckets.map((b) => b.deliveredKwh)),
      demandKwh: Math.max(...full.buckets.map((b) => b.demandKwh)),
    };
  })();

  // the figures for the step the slider shows: worked out from the series (or DISCOM bill seed on full past month)
  const useBillSeed = !isCurrent && seed?.source === 'bill' && day === endOfMonth;
  const shown: OaBucketsData | null = useBillSeed
    ? seed
    : series
      ? oaSeriesStep(series, query)
      : (query === `day=${anchorDay}` ? seed : null);
  const loading = !series && !error;
  // the month-end warning: the running month's end as projected now, whichever day the slider shows
  const alert = isCurrent && series ? unusedOaAlert(oaSeriesStep(series, `day=${endOfMonth}`), today, endOfMonth) : null;
  const oa = addMonths(isMonth ? next : current, -1);
  const title = isStart
    ? `Start of ${monthLabel(current)}: ${monthLabel(oa)} OA stored, before consumption`
    : isMonth
      ? `Consumption in ${monthLabel(next)}: ${monthLabel(current)} OA, from the forecast`
      : `Consumption to ${dayLabel(day!)}: ${monthLabel(oa)} OA energy used`;
  const sub = shown && isStart ? (
    <>Before consumption in {monthLabel(current)} begins. OA stock: all of {monthLabel(oa)}’s {sourceWords(sources)} stored in the upper buckets; lower consumption buckets start at 0 {shown.source === 'bill' ? 'MVAh' : 'MWh'}.</>
  ) : shown && isMonth ? (
    <>Next month’s OA stock is the day-ahead forecast for {monthLabel(current)}’s {sourceWords(sources)}. {shown.projected
      ? <>Its consumption is projected at {monthLabel(current)}’s daily average over {shown.projected.basisDays} days of meter data, so the stock is drawn down across the month.</>
      : <>There’s no meter data yet to project its consumption from.</>}</>
  ) : shown && isFuture ? (
    <>{shown.projected
      ? <>Projected at {monthLabel(today.slice(0, 7))}’s daily average through {dayLabel(day!)} ({shown.projected.basisDays} days of meter data). </>
      : <>There’s no meter data yet to project consumption from. </>}OA stock: {monthLabel(oa)}’s IEX trades and day-ahead solar forecast{sources?.iex && sources.solar ? ', IEX first' : ''}; the grid covers the rest · {shown.source === 'forecast' ? 'forecast + IEX trades' : 'plant meter'}{shown.days.partial
      ? <> · <Chip tone="warning">Projected</Chip></> : null}</>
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
        {alert ? <UnusedOaNotice alert={alert} nextMonth={monthLabel(next)} /> : null}
        <div className="ecv-ov-bk-wrap">
          {shown && shown.buckets.length
            ? <OaBuckets buckets={shown.buckets} total={shown.total} partial={shown.days.partial} source={shown.source} scale={monthScale} sources={sources} costs={costs}
              oaLabel={monthLabel(shown.oaMonth)} monthText={isStart ? `Start of ${monthLabel(current)}` : isMonth ? monthLabel(next) : dayLabel(day!)} back={back}
              bankFrom={shown.banking?.fromMonth ? monthLabel(shown.banking.fromMonth) : null}
              bankTo={shown.banking?.outKnown && sources?.solar !== false ? monthLabel(addMonths(shown.consumptionMonth, 1)) : null}
              timeline={<OaDaySlider points={points} index={index} onIndex={onSlider} />} hideLapsed />
            : <p className="eg-muted">{loading ? 'Loading…' : error ?? 'Nothing to show yet.'}</p>}
          {shown && shown.buckets.length && sources?.solar !== false
            ? <OaBankingStrip banking={shown.banking} month={shown.consumptionMonth} partial={shown.days.partial}
              projected={isMonth || isFuture || !!shown.projected} unit={shown.source === 'bill' ? 'MVAh' : 'MWh'} /> : null}
        </div>
        {/* without buckets for a step (still loading, or no figures), the timeline still shows so it can be moved */}
        {shown && shown.buckets.length ? null : <OaDaySlider points={points} index={index} onIndex={onSlider} />}
      </Card>
    </section>
  );
}
