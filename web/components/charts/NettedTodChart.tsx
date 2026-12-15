'use client';
import { useId, useState } from 'react';
import { inr, rupees } from '@/lib/format';
import type { NettedSlot } from '@/lib/settled';

// The consumption month's metered energy by the bill's ToD windows, netted over the month the way the bill settles a
// window (lib/settled.ts netMeteredSlot): IEX first, then solar, banking as drawn; grid is what's left; what's beyond
// the whole slot's consumption is excess. Same look as Energy → Month to date's ToD view (one bar per window, width
// its duration, height average kW, demand dotted), but no surplus solar sits next to grid in the same slot: that
// surplus has covered the grid. A slot that runs past midnight is drawn as two bars and read as one.

export interface NettedSlotProps {
  slot: string;
  name: string;
  /** e.g. "19:00–03:00" */
  window: string;
  /** [start, end) block indexes (0–96) of each bar; a window past midnight is two */
  bars: [number, number][];
  hours: number;
  n: NettedSlot;
  /** volume-weighted ₹/kWh of the slot's grid, as Month to date prices it */
  gridRate: number | null;
}

const W = 1000, H = 340, L = 58, R = 12, T = 34, B = 58;
const PW = W - L - R, PH = H - T - B;
const X = (block: number) => L + (block / 96) * PW;
const hhmm = (b: number) => (b === 96 ? '24:00' : `${String(Math.floor(b / 4)).padStart(2, '0')}:${String((b % 4) * 15).padStart(2, '0')}`);
const energy = (kwh: number) => (Math.abs(kwh) >= 1000 ? `${inr(kwh / 1000, 1)} MWh` : `${inr(Math.round(kwh))} kWh`);
const EPS = 0.5;

type Layer = { key: string; label: string; kwh: number; cls?: string; fill?: string; note?: string };

export function NettedTodChart({ slots, days }: { slots: NettedSlotProps[]; days: number }) {
  const id = useId().replace(/:/g, '');
  const biggest = slots.reduce((m, s, i) => (s.n.demandKwh > (slots[m]?.n.demandKwh ?? -1) ? i : m), 0);
  const [pinned, setPinned] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const activeIdx = hover ?? pinned ?? biggest;
  const active = slots[activeIdx];
  if (!active) return null;

  const hatch = (k: 'iex' | 'solar') => `url(#${id}-x-${k})`;
  const layersOf = (s: NettedSlotProps): Layer[] => [
    { key: 'iex', label: 'Power exchange used', kwh: s.n.iexUsedKwh, cls: 'f-iex', note: s.n.excessIexKwh > EPS ? `of ${energy(s.n.iexKwh)} bought` : undefined },
    { key: 'solar', label: 'Solar used', kwh: s.n.solarUsedKwh, cls: 'f-solar', note: s.n.solarKwh > EPS ? `of ${energy(s.n.solarKwh)} generated` : undefined },
    { key: 'bank', label: 'Banking', kwh: s.n.bankKwh, cls: 'f-battery' },
    { key: 'grid', label: 'Grid', kwh: s.n.gridKwh, cls: 'f-grid', note: s.gridRate != null && s.n.gridKwh > EPS ? `@ ₹${s.gridRate.toFixed(2)}/kWh` : undefined },
    { key: 'xiex', label: 'Excess IEX', kwh: s.n.excessIexKwh, fill: hatch('iex'), note: 'beyond the window’s consumption' },
    { key: 'xsolar', label: 'Excess solar', kwh: s.n.excessSolarKwh, fill: hatch('solar'), note: 'beyond the window’s consumption' },
  ];
  const avgKw = (kwh: number, s: NettedSlotProps) => (s.hours > 0 && days > 0 ? kwh / (s.hours * days) : 0);
  const peak = Math.max(1, ...slots.flatMap((s) => [avgKw(layersOf(s).reduce((t, l) => t + l.kwh, 0), s), avgKw(s.n.demandKwh, s)]));
  const rawStep = peak / 3, mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((v) => v >= rawStep) ?? rawStep;
  const yMax = step * Math.ceil((peak * 1.12) / step);
  const Y = (kw: number) => T + PH - (kw / yMax) * PH;
  const ticks = Array.from({ length: Math.round(yMax / step) + 1 }, (_, i) => i * step);
  const bounds = [...new Set(slots.flatMap((s) => s.bars.flat()))].sort((a, b) => a - b)
    .filter((b, i, all) => b === 0 || b === 96 || ((b - (all[i - 1] ?? -99)) * PW / 96 >= 52 && ((96 - b) * PW / 96 >= 52)));

  const a = active.n;
  const avoidedRs = active.gridRate != null ? a.offsetKwh * active.gridRate : null;

  return (
    <div className="ecv-tod ecv-nx">
      <div className="eg-readout ecv-tod__readout" aria-live="polite">
        <div className="eg-readout__when">
          <b>{active.name} · {active.window}</b>
          <span>{inr(active.hours, active.hours % 1 ? 2 : 0)} h · {days} day{days === 1 ? '' : 's'} · netted over the month{pinned === activeIdx ? ' · pinned' : ''}</span>
          {pinned !== null ? <button type="button" className="ecv-tod__unpin" onClick={() => setPinned(null)} aria-label="Unpin window">×</button> : null}
        </div>
        <div className="eg-readout__items">
          <div className="eg-readout__item">
            <span className="eg-readout__label"><span className="eg-swatch eg-swatch--line" />Consumed</span>
            <span className="eg-readout__value">{energy(a.demandKwh)}</span>
          </div>
          {layersOf(active).filter((l) => l.kwh > EPS || l.key === 'grid').map((l) => (
            <div key={l.key} className="eg-readout__item">
              <span className="eg-readout__label"><span className={`eg-swatch ecv-nx-sw--${l.key}`} />{l.label}</span>
              <span className="eg-readout__value">{energy(l.kwh)}</span>
              {l.note ? <span className="eg-readout__note">{l.note}</span> : null}
            </div>
          ))}
        </div>
        <div className="ecv-tod__summary">
          <div><span>Grid, 15 min at a time</span><b>{energy(a.blockGridKwh)}</b></div>
          <div><span>Covered by netting</span><b>{a.offsetKwh > EPS ? energy(a.offsetKwh) : '—'}</b></div>
          <div><span>Grid after netting</span><b>{energy(a.gridKwh)}</b></div>
          <div><span>Grid cost avoided</span><b>{avoidedRs != null && a.offsetKwh > EPS ? rupees(avoidedRs) : '—'}</b></div>
        </div>
      </div>

      <svg className="eg-svg ecv-tod__svg" viewBox={`0 0 ${W} ${H}`} role="img"
        aria-label="Consumption by the bill's ToD windows, netted over the month: average kW per window, stacked by source"
        onMouseLeave={() => setHover(null)}>
        <defs>
          {(['iex', 'solar'] as const).map((k) => (
            <pattern key={k} id={`${id}-x-${k}`} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="6" height="6" fill="transparent" />
              <line x1="0" y1="0" x2="0" y2="6" className={`s-${k}`} strokeWidth="3" />
            </pattern>
          ))}
        </defs>
        <text x={L - 10} y={T - 14} className="eg-axis eg-axis--unit" textAnchor="end">avg kW</text>
        {ticks.map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={Y(v)} y2={Y(v)} className={v ? 'eg-gridline' : 'eg-baseline'} />
            <text x={L - 10} y={Y(v) + 4} className="eg-axis" textAnchor="end">{inr(v)}</text>
          </g>
        ))}

        {slots.map((s, si) => {
          const dim = activeIdx !== si ? ' is-dim' : '';
          const layers = layersOf(s);
          const supply = layers.reduce((t, l) => t + l.kwh, 0);
          const demandKw = avgKw(s.n.demandKwh, s);
          const widest = s.bars.reduce((m, b, i) => (b[1] - b[0] > (s.bars[m]![1] - s.bars[m]![0]) ? i : m), 0);
          return (
            <g key={s.slot} className={'ecv-tod__run' + dim}>
              {s.bars.map(([b0, b1], bi) => {
                const x0 = X(b0) + 1.5, x1 = X(b1) - 1.5, w = Math.max(1, x1 - x0);
                let base = 0;
                const main = bi === widest;
                return (
                  <g key={b0}>
                    {layers.map((l) => {
                      const h = avgKw(l.kwh, s);
                      if (h <= 0) return null;
                      const y0 = Y(base), y1 = Y(base + h);
                      base += h;
                      const tall = main && y0 - y1 >= 16 && w >= 46;
                      return (
                        <g key={l.key}>
                          <rect x={x0} y={y1} width={w} height={Math.max(0.5, y0 - y1)}
                            className={l.cls ? `${l.cls} ecv-tod__seg` : `ecv-nx__x ecv-nx__x--${l.key}`} style={l.fill ? { fill: l.fill } : undefined} />
                          {tall ? <text x={x0 + 6} y={y0 - 6} className="ecv-tod__seglabel">{energy(l.kwh)}</text> : null}
                        </g>
                      );
                    })}
                    {demandKw > 0 ? <line x1={x0} x2={x1} y1={Y(demandKw)} y2={Y(demandKw)} className="ecv-tod__demand" /> : null}
                    {main && w >= 24 && supply > 0 ? <text x={(x0 + x1) / 2} y={Y(Math.max(demandKw, avgKw(supply, s))) - 7} className="eg-axis eg-axis--strong" textAnchor="middle">{energy(s.n.demandKwh)}</text> : null}
                    <text x={b1 >= 95 && w < 90 ? x1 + 4 : b0 === 0 && w < 90 ? x0 : (x0 + x1) / 2} y={H - 14}
                      className={'eg-axis eg-axis--strong' + (w < 90 ? ' ecv-tod__label--sm' : '')}
                      textAnchor={b1 >= 95 && w < 90 ? 'end' : b0 === 0 && w < 90 ? 'start' : 'middle'}>
                      {w >= 12 ? (main ? `${s.name} · ${inr(s.hours, s.hours % 1 ? 2 : 0)} h` : s.name) : ''}
                    </text>
                    <rect x={x0} y={T} width={w} height={PH + 26} className="ecv-tod__hit" tabIndex={0}
                      aria-label={`${s.name} ${s.window}: consumed ${energy(s.n.demandKwh)}, grid after netting ${energy(s.n.gridKwh)}`}
                      onMouseEnter={() => setHover(si)} onFocus={() => setHover(si)} onBlur={() => setHover(null)}
                      onClick={() => setPinned(pinned === si ? null : si)}
                      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setPinned(pinned === si ? null : si); } }} />
                  </g>
                );
              })}
            </g>
          );
        })}

        {bounds.map((b) => (
          <text key={b} x={X(b)} y={H - 34} className="eg-axis" textAnchor={b === 0 ? 'start' : b === 96 ? 'end' : 'middle'}>{hhmm(b)}</text>
        ))}
      </svg>
    </div>
  );
}
