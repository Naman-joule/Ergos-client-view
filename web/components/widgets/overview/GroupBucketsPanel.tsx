'use client';

import { useEffect, useMemo, useState } from 'react';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { addMonths, monthLabel } from '@/lib/bill-month';
import { monthEnd } from '@/lib/month-period';
import { dayPoints } from '@/lib/oa-timeline';
import { oaSeriesStep, type OaSeries } from '@/lib/oa-series';
import { groupOaAlert, unusedOaAlert } from '@/lib/oa-alert';
import { groupStep, type GroupBucketsData, type GroupWindowSet } from '@/lib/group-overview';
import { sumOaCosts, type OaCostsIn } from '@/lib/oa-buckets';
import { OaBuckets } from './OaBuckets';
import { OaBankingStrip } from './OaBankingStrip';
import { OaDaySlider, dayLabel, dayPointsOf } from './OaDaySlider';
import { UnusedOaNotice } from './UnusedOaNotice';
import { shortNames } from '@/lib/plant-names';

/**
 * The group Overview's OA buckets: the plant Overview's bucket card (OaBuckets) with every plant's buckets added up,
 * window by window. The day slider works as it does for one plant: one request brings every plant's series, and each
 * step is each plant's step (oaSeriesStep) added up, here in the browser.
 */
export function GroupBucketsPanel({ plantIds, plantNames, current, today, initial, plantCount, plantCosts }: {
  plantIds: number[];
  /** the plants' names, in plantIds' order (the set headings when plants are on different ToD windows) */
  plantNames: string[];
  /** the month the Overview shows, 'YYYY-MM' */
  current: string;
  /** today, 'YYYY-MM-DD' (IST) */
  today: string;
  /** the group at the view's opening step (today, or the month's last day), from the server */
  initial: GroupBucketsData | null;
  /** plants in the group, with or without OA figures */
  plantCount: number;
  /** each plant's realised costs for the bill month, in plantIds' order (null where it has none) */
  plantCosts: (OaCostsIn | null)[];
}) {
  const short = useMemo(() => shortNames(plantNames), [plantNames]);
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

  // one steady height scale over the month for each window set: its last day's figures
  const scales = useMemo(() => {
    const out = new Map<string, { storedKwh: number; demandKwh: number }>();
    if (!series) return out;
    const full = groupStep(series, `day=${endOfMonth}`);
    for (const set of full?.sets ?? []) {
      if (set.buckets.length) out.set(set.key, {
        storedKwh: Math.max(...set.buckets.map((b) => b.deliveredKwh)),
        demandKwh: Math.max(...set.buckets.map((b) => b.demandKwh)),
      });
    }
    return out;
  }, [series, endOfMonth]);

  const shown: GroupBucketsData | null = series ? groupStep(series, key) : key === `day=${anchorDay}` ? initial : null;
  const loading = !series && !error;
  // the running month's warning: OA each plant is estimated to still hold at the month's end, window by window
  const alert = useMemo(() => (isCurrent && series
    ? groupOaAlert(series.map((s, i) => ({ name: short[i] ?? `Plant ${i + 1}`,
      alert: s ? unusedOaAlert(oaSeriesStep(s, `day=${endOfMonth}`), today, endOfMonth) : null })))
    : null), [isCurrent, series, short, endOfMonth, today]);
  const oa = addMonths(current, -1);
  const left = plantCount - (shown?.plants ?? initial?.plants ?? plantCount);
  // the plants whose buckets are added up, with no realised figures: their rates are left out of the window's price
  const noRates = !isFuture && shown
    ? [...new Set(shown.sets.flatMap((s) => s.plants.filter((i) => !plantCosts[i]).map((i) => short[i] ?? `Plant ${i + 1}`)))]
    : [];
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
      {noRates.length ? <> · <Chip tone="warning">Rates left out: {noRates.join(', ')} {noRates.length === 1 ? 'has' : 'have'} no realised figures for {monthLabel(current)}</Chip></> : null}
      {shown.mixedWindows ? <> · <Chip tone="warning">Plants are on different ToD windows: one chart per set</Chip></> : null}
      {shown.days.partial ? <> · <Chip tone="warning">{isFuture ? 'Projected' : `Provisional${shown.days.to ? ` · to ${dayLabel(shown.days.to)}` : ''}`}</Chip></> : null}</>
  ) : loading ? 'Loading…' : error ? 'Timeline unavailable' : `Waiting for ${monthLabel(oa)}’s UPSLDC accounts`;

  return (
    <section id="oa-buckets" className="ecv-pd-anchor">
      <Card title={title} sub={sub}>
        {alert ? <UnusedOaNotice alert={alert} nextMonth={monthLabel(addMonths(current, 1))} /> : null}
        <div className="ecv-ov-bk-wrap">
          {shown && shown.buckets.length
            ? shown.sets.map((set, i) => (
              <div key={set.key} className={shown.sets.length > 1 ? 'ecv-group-set' : undefined}>
                {shown.sets.length > 1 ? <SetHead set={set} names={plantNames} /> : null}
                <OaBuckets buckets={set.buckets} total={set.total} partial={shown.days.partial} source={shown.source === 'bill' ? 'meter' : shown.source}
                  scale={scales.get(set.key) ?? null} sources={null} costs={sumOaCosts(set.plants.map((p) => plantCosts[p]))} oaLabel={monthLabel(shown.oaMonth)}
                  monthText={isStart ? `Start of ${monthLabel(current)}` : dayLabel(day!)} back={back}
                  bankFrom={shown.banking?.fromMonth ? monthLabel(shown.banking.fromMonth) : null}
                  bankTo={shown.banking?.outKnown ? monthLabel(addMonths(shown.consumptionMonth, 1)) : null}
                  timeline={i === shown.sets.length - 1 ? <OaDaySlider points={points} index={index} onIndex={move} /> : null}
                  hideLapsed
                  plantShares={Object.fromEntries(Object.entries(set.byPlant).map(([label, rows]) =>
                    [label, rows.map((r) => ({ name: short[r.plant] ?? `Plant ${r.plant + 1}`, overCapKwh: 0, solarLeftKwh: r.solarLeftKwh }))]))} />
              </div>))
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

/** The heading of one window set's chart: how many plants, their windows, and which plants. */
function SetHead({ set, names }: { set: GroupWindowSet; names: string[] }) {
  const windows = set.buckets.filter((b) => b.tod !== 0).map((b) => b.label);
  return (
    <div className="ecv-group-set__head">
      <b>{set.plants.length} plant{set.plants.length === 1 ? '' : 's'} · {windows.join(' · ')}</b>
      <span>{set.plants.map((i) => names[i] ?? `Plant ${i + 1}`).join(', ')}</span>
    </div>
  );
}

