'use client';
import { useState } from 'react';
import type { AreaHoverRow, AreaSeries, SeriesKey } from '@/lib/ui/ergos';
import { inr } from '@/lib/format';
import { blockEnd } from '@/lib/time';
import { useErgosDraw } from './useErgos';

type OaSrc = 'iex' | 'solar';
const OA_ORDER: OaSrc[] = ['iex', 'solar'];
const OA_META: Record<OaSrc, { key: SeriesKey; label: string; icon: string }> = {
  solar: { key: 'solar', label: 'Solar', icon: 'solar' },
  iex: { key: 'iex', label: 'Power exchange', icon: 'exchange' },
};

export interface SupplyProps {
  demand: number[]; solar?: number[]; solarUsed: number[]; iex: number[]; iexUsed: number[]; surplus: number[];
  iexRate: (number | null)[]; now: number; dayLabel: string; isToday: boolean;
  /** Pre-rendered icon SVG markup by name (server-generated), so the client bundle carries no icon map. */
  icons: Record<string, string>;
}

function Ico({ svg }: { svg: string }) {
  return <span className="ecv-ico" aria-hidden="true" dangerouslySetInnerHTML={{ __html: svg }} />;
}

export function SupplyChart({ demand, solar, solarUsed, iex, iexUsed, surplus, iexRate, now, dayLabel, icons, isToday }: SupplyProps) {
  const solarTotal = solar ?? solarUsed.map((v, i) => v + (surplus[i] ?? 0));
  const has = (arr: number[]) => arr.some((v, i) => i <= now && v > 0.5);
  const oaSources = OA_ORDER.filter((s) => has(s === 'iex' ? iex : solarTotal));

  const [oaOn, setOaOn] = useState<Record<OaSrc, boolean>>({ iex: true, solar: true });
  const [topRow, setTopRow] = useState<AreaHoverRow | null>(null);
  const [oaRow, setOaRow] = useState<AreaHoverRow | null>(null);

  const upTo = (a: number[]) => a.map((v, i) => (i <= now ? v : null));
  const demandPeak = demand.slice(0, now + 1).reduce((mx, v) => (v > mx ? v : mx), 0);
  const oaActive = oaSources.filter((s) => oaOn[s]);
  const oaPeak = oaActive.reduce((mx, s) => {
    const arr = s === 'iex' ? iex : solarTotal;
    for (let idx = 0; idx <= now; idx++) if ((arr[idx] ?? 0) > mx) mx = arr[idx] ?? 0;
    return mx;
  }, 0);

  const topRef = useErgosDraw((E, host) => {
    E.areaChart(host, {
      stacked: true, series: [], line: { label: 'Demand', values: upTo(demand), forecast: false },
      length: demand.length, yMax: demandPeak > 0.5 ? undefined : 100,
      now, cursorMax: now, height: 280, unit: 'kW', slots: true,
      label: `Demand on ${dayLabel}, 15-minute blocks. Use arrow keys to move between blocks.`,
      onHover: setTopRow,
    });
  }, JSON.stringify([demand, now, demandPeak]));

  const oaRef = useErgosDraw((E, host) => {
    if (!oaActive.length || oaPeak <= 0.5) return;
    const series: AreaSeries[] = oaActive.map((s) => ({
      key: OA_META[s].key, label: OA_META[s].label, values: upTo(s === 'iex' ? iex : solarTotal),
    }));
    E.areaChart(host, {
      stacked: false, series, length: demand.length, now, cursorMax: now,
      height: 240, unit: 'kW', slots: true,
      label: `Solar and power exchange on ${dayLabel}, 15-minute blocks. Use arrow keys to move between blocks.`,
      onHover: setOaRow,
    });
  }, JSON.stringify([iex, solarTotal, now, oaOn, oaPeak]));

  const i1 = Math.max(0, Math.min(now, topRow ? topRow.index : now));
  const i2 = Math.max(0, Math.min(now, oaRow ? oaRow.index : now));
  const oaVal = (s: OaSrc) => (s === 'iex' ? iex[i2] : solarTotal[i2]) ?? 0;
  const rate2 = iexRate[i2];
  const oaNote: Record<OaSrc, string> = {
    iex: (iex[i2] ?? 0) <= 0.5 ? 'Not purchased'
      : (iex[i2] ?? 0) - (iexUsed[i2] ?? 0) > 0.5 ? `${inr(Math.round((iex[i2] ?? 0) - (iexUsed[i2] ?? 0)))} kW above demand`
      : rate2 ? `@ ₹${rate2.toFixed(2)} / kWh` : 'Cleared',
    solar: oaVal('solar') <= 0.5 ? 'No generation'
      : (surplus[i2] ?? 0) > 0.5 ? `${inr(Math.round(surplus[i2] ?? 0))} kW beyond demand`
      : 'Captive solar',
  };
  const oaFocus = oaRow?.focus ? oaSources.find((s) => OA_META[s].key === oaRow.focus) : undefined;

  return (
    <>
      <div className="ecv-supply__bar">
        <span className="eg-overline ecv-supply__subhead">Demand</span>
        <div className="eg-legend">
          <span><span className="eg-swatch eg-swatch--line" />Total demand</span>
        </div>
      </div>
      <div className="eg-readout">
        <div className="eg-readout__when">
          <b>{dayLabel} · {blockEnd(i1 + 1)}</b>
          <span>{!topRow || topRow.index === now ? 'Latest block in view' : `Block ${i1 + 1} of 96`}</span>
        </div>
        <div className="eg-readout__items">
          <div className="eg-readout__item" data-key="demand">
            <span className="eg-readout__label"><span className="eg-swatch eg-swatch--line" />Total demand</span>
            <span className="eg-readout__value">{inr(Math.round(demand[i1] ?? 0))} kW</span>
          </div>
        </div>
      </div>
      <div className="ecv-supply__wrap">
        <div ref={topRef} className="eg-chart ecv-chart-gap ecv-supply" />
        {/* the design system labels the area after the last reading "Forecast"; nothing is forecast here */}
        {now < 95 ? <span className="ecv-supply__after">{isToday ? 'Rest of today' : now < 0 ? 'No readings' : `No readings after ${blockEnd(now + 1)}`}</span> : null}
      </div>

      <div className="ecv-supply__subchart">
        <div className="ecv-supply__bar">
          <span className="eg-overline ecv-supply__subhead">Solar &amp; Power exchange</span>
          {oaSources.length ? (
            <div className="eg-row ecv-srcchips" role="group" aria-label="Solar and power exchange sources shown">
              {oaSources.map((s) => (
                <button key={s} type="button" className="eg-srcchip" data-series={OA_META[s].key} aria-pressed={oaOn[s]}
                  onClick={() => setOaOn((o) => ({ ...o, [s]: !o[s] }))}>
                  <span className="eg-srcchip__ic"><Ico svg={icons[OA_META[s].icon] ?? ''} /></span>{OA_META[s].label}
                </button>
              ))}
            </div>
          ) : null}
        </div>
        {oaSources.length ? (
          <>
            <div className="eg-readout">
              <div className="eg-readout__when">
                <b>{dayLabel} · {blockEnd(i2 + 1)}</b>
                <span>{!oaRow || oaRow.index === now ? 'Latest block in view' : `Block ${i2 + 1} of 96`}</span>
              </div>
              <div className="eg-readout__items">
                {oaSources.map((s) => (
                  <div key={s} className={'eg-readout__item' + (oaFocus === s ? ' is-focus' : '')} data-key={s}>
                    <span className="eg-readout__label">
                      <span className="eg-swatch" data-series={OA_META[s].key} />
                      <Ico svg={icons[OA_META[s].icon] ?? ''} />{OA_META[s].label}
                    </span>
                    <span className="eg-readout__value">{inr(Math.round(oaVal(s)))} kW</span>
                    <span className="eg-readout__note">{oaNote[s]}</span>
                  </div>
                ))}
              </div>
            </div>
            {oaActive.length && oaPeak > 0.5 ? (
              <div className="ecv-supply__wrap">
                <div ref={oaRef} className="eg-chart ecv-chart-gap ecv-supply" />
                {now < 95 ? <span className="ecv-supply__after">{isToday ? 'Rest of today' : now < 0 ? 'No readings' : `No readings after ${blockEnd(now + 1)}`}</span> : null}
              </div>
            ) : (
              <p className="eg-muted ecv-supply__empty">Select Power exchange or Solar above to view the chart.</p>
            )}
          </>
        ) : (
          <p className="eg-muted ecv-supply__empty">No solar generation or power exchange purchases for this day.</p>
        )}
      </div>
    </>
  );
}
