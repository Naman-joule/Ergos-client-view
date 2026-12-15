'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { Icon } from '@/components/ui/Icon';
import { addMonths, monthLabel } from '@/lib/bill-month';
import { dayPoints } from '@/lib/oa-timeline';
import type { OaSources } from '@/lib/oa-buckets';
import type { OaBucketsData } from '@/lib/queries/settlement';
import { OaBuckets } from './OaBuckets';
import { OaDaySlider, dayLabel } from './OaDaySlider';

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
 * The Overview's OA buckets card for the current month. The day slider under the bucket picks a day so far: the
 * buckets then show the month to date as it stood on that day, so sliding back refills the OA stock and drops the
 * consumption. The page opens on today (rendered on the server, `initial`). Days already fetched are kept, so sliding
 * back and forth doesn't ask twice.
 */
export function OaBucketsPanel({ plantId, current, today, initial, sources, settlementHref }: {
  plantId: number;
  /** this month, 'YYYY-MM': the month the Overview counts as "so far" */
  current: string;
  /** today, 'YYYY-MM-DD' (IST): the day slider runs over the days of the current month up to it */
  today: string;
  /** the current month's buckets as of today (the server's figures), or null when there's no OA account */
  initial: OaBucketsData | null;
  /** the OA sources the plant has (IEX, solar, or both): the buckets draw only those */
  sources: OaSources | null;
  /** the ToD settlement link for the current month */
  settlementHref: string;
}) {
  const days = dayPoints(today);
  const last = days.length - 1;
  const [dayIndex, setDayIndex] = useState(last);
  const day = days[dayIndex] ?? today;
  // today's figures are the month view: the same as the server's, marked with the day they're as of
  const seed: OaBucketsData | null = initial ? { ...initial, day: today } : null;
  const [data, setData] = useState<OaBucketsData | null>(seed);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cache = useRef(new Map<string, OaBucketsData | null>([[`day=${today}`, seed]]));
  // the plant's height scale across every month: fetched once, so the buckets keep one scale as the slider moves
  const [scale, setScale] = useState<{ storedKwh: number; demandKwh: number } | null>(null);
  useEffect(() => {
    const ctl = new AbortController();
    fetch(`/api/oa-buckets?plant=${plantId}&scale=1`, { signal: ctl.signal, cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((s) => { if (s) setScale(s); })
      .catch(() => {});                               // no shared scale: the buckets keep their own (still correct)
    return () => ctl.abort();
  }, [plantId]);

  // the figures for the day the slider shows: at once when cached (the prefetch below fills the cache), else fetched
  // now. A slide that comes before an unfinished fetch cancels it, so the buckets follow the slider as it moves.
  const query = `day=${day}`;
  useEffect(() => {
    if (cache.current.has(query)) {
      setData(cache.current.get(query) ?? null);
      setLoading(false);
      setError(null);
      return;
    }
    const ctl = new AbortController();
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const res = await fetch(`/api/oa-buckets?plant=${plantId}&${query}`, { signal: ctl.signal, cache: 'no-store' });
        if (res.status === 404) {
          cache.current.set(query, null);
          setData(null);
        } else if (res.ok) {
          const next = (await res.json()) as OaBucketsData;
          cache.current.set(query, next);
          setData(next);
        } else {
          throw new Error(`HTTP ${res.status}`);
        }
      } catch {
        if (!ctl.signal.aborted) setError('Could not load these figures. Move the slider to try again.');
      } finally {
        if (!ctl.signal.aborted) setLoading(false);
      }
    })();
    return () => ctl.abort();
  }, [query, plantId]);

  // Prefetch, one at a time in the background: every day so far. Each is cached when it arrives, so sliding onto it
  // shows its figures straight away.
  const daysKey = days.join(',');
  useEffect(() => {
    const ctl = new AbortController();
    const keys = daysKey.split(',').filter(Boolean).map((d) => `day=${d}`);
    (async () => {
      for (const key of keys) {
        if (ctl.signal.aborted) return;
        if (cache.current.has(key)) continue;
        try {
          const res = await fetch(`/api/oa-buckets?plant=${plantId}&${key}`, { signal: ctl.signal, cache: 'no-store' });
          if (res.status === 404) cache.current.set(key, null);
          else if (res.ok) cache.current.set(key, (await res.json()) as OaBucketsData);
        } catch {
          return;                                   // aborted (the page moved on) or unreachable: stop quietly
        }
      }
    })();
    return () => ctl.abort();
  }, [plantId, daysKey]);

  // the data on screen, only when it is for the day the slider shows (the last loaded one stays dimmed meanwhile)
  const shown = data && data.day === day ? data : null;
  const oa = addMonths(current, -1);
  const title = `Consumption to ${dayLabel(day)}: ${monthLabel(oa)} OA energy used`;
  const sub = shown ? (
    <>Month to date through {dayLabel(day)}. The OA stock is all of {monthLabel(oa)}’s {sourceWords(sources)}: each bucket stores its ToD window’s share, and the pipes fill that window’s consumption so far{sources?.iex && sources.solar ? ', IEX first' : ''}; the grid covers the rest · {shown.source === 'bill'
      ? `from DISCOM bill${shown.bill?.no ? ` ${shown.bill.no}` : ''}`
      : 'plant meter'}{shown.days.partial
      ? <> · <Chip tone="warning">Provisional{shown.days.to ? ` · to ${dayMon(shown.days.to)}` : ''}</Chip></> : null}</>
  ) : loading ? `Loading…` : `Waiting for ${monthLabel(oa)}’s UPSLDC account`;

  return (
    <section id="oa-buckets" className="ecv-pd-anchor">
      <Card title={title} sub={sub}
        actions={<Link className="eg-btn eg-btn--sm" href={settlementHref}>ToD settlement<Icon name="arrow-right" size={14} /></Link>}>
        {/* the figures on screen stay mounted while the requested ones load (dimmed only while a fetch is out), so the
            buckets ease from one day's levels to the next rather than disappearing and reappearing */}
        <div className="ecv-ov-bk-wrap" aria-busy={loading || undefined}>
          {data && data.buckets.length
            ? <OaBuckets buckets={data.buckets} total={data.total} partial={data.days.partial} source={data.source} scale={scale} sources={sources}
                oaLabel={monthLabel(data.oaMonth)} monthText={dayLabel(day)}
                timeline={days.length > 1 ? (
                  <OaDaySlider days={days} index={dayIndex} onIndex={(i) => setDayIndex(Math.min(last, Math.max(0, i)))} />
                ) : null} />
            : <p className="eg-muted">{loading ? 'Loading…' : 'Nothing to show yet.'}</p>}
        </div>
        {error ? <p className="ecv-ov-tl__error" role="alert">{error}</p> : null}
      </Card>
    </section>
  );
}
