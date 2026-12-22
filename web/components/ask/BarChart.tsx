'use client';
import { useState } from 'react';
import type { SeriesKey } from '@/lib/ui/ergos';

// Grouped or stacked bars on design-system tokens (s-/f-<slot> colours, eg-axis, eg-gridline), sized like
// LineChart. Hovering or focusing a category shows its values.

export interface BarSeries { key: string; label: string; slot: SeriesKey; values: (number | null)[] }

const W = 1000, H = 310, L = 64, R = 14, T = 32, B = 46;
const PW = W - L - R, PH = H - T - B;

function nice(lo: number, hi: number) {
  if (hi - lo < 1e-9) hi = lo + 1;
  const raw = (hi - lo) / 4, mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  return { min: Math.floor(lo / step) * step, max: Math.ceil(hi / step) * step, step };
}

export function BarChart({ x, series, stacked, fmt, xLabel, ticks, aria }: {
  x: string[]; series: BarSeries[]; stacked: boolean; fmt: (v: number) => string;
  xLabel: (i: number) => string; ticks: number[]; aria: string;
}) {
  const n = x.length;
  const totals = x.map((_, i) => series.map((s) => s.values[i] ?? 0));
  const ups = stacked ? totals.map((t) => t.filter((v) => v > 0).reduce((a, v) => a + v, 0)) : totals.flat();
  const downs = stacked ? totals.map((t) => t.filter((v) => v < 0).reduce((a, v) => a + v, 0)) : totals.flat();
  const { min, max, step } = nice(Math.min(0, ...downs), Math.max(0, ...ups));
  const Y = (v: number) => T + PH - ((v - min) / (max - min || 1)) * PH;
  const band = PW / Math.max(n, 1);
  const inner = band * 0.72;
  const bw = stacked ? inner : inner / Math.max(series.length, 1);
  const yTicks = Array.from({ length: Math.round((max - min) / step) + 1 }, (_, k) => min + k * step);
  const [hi, setHi] = useState<number | null>(null);

  return (
    <div className="ecv-hist__plot" tabIndex={0} aria-label={`${aria}. Use the left and right arrow keys to read values.`}
      onMouseLeave={() => setHi(null)} onBlur={() => setHi(null)}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight') { e.preventDefault(); setHi((v) => Math.min(n - 1, (v ?? -1) + 1)); }
        if (e.key === 'ArrowLeft') { e.preventDefault(); setHi((v) => Math.max(0, (v ?? n) - 1)); }
        if (e.key === 'Escape') setHi(null);
      }}>
      <svg className="eg-svg ecv-hist__svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={aria}>
        {yTicks.map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={Y(v)} y2={Y(v)} className={v === 0 ? 'eg-baseline' : 'eg-gridline'} />
            <text x={L - 10} y={Y(v) + 4} className="eg-axis" textAnchor="end">{fmt(v)}</text>
          </g>
        ))}
        {x.map((_, i) => {
          const x0 = L + i * band + (band - inner) / 2;
          let up = 0, down = 0;
          return (
            <g key={i} onMouseEnter={() => setHi(i)} opacity={hi == null || hi === i ? 1 : 0.55}>
              <rect x={L + i * band} y={T} width={band} height={PH} fill="transparent" />
              {series.map((s, k) => {
                const v = s.values[i];
                if (v == null || v === 0) return null;
                let a: number, b: number;
                if (stacked) { if (v > 0) { a = up; b = up += v; } else { a = down; b = down += v; } } else { a = 0; b = v; }
                const top = Y(Math.max(a, b)), h = Math.max(1, Math.abs(Y(a) - Y(b)));
                return <rect key={s.key} className={`f-${s.slot}`} x={stacked ? x0 : x0 + k * bw} y={top} width={Math.max(1, bw - (stacked ? 0 : 2))} height={h} rx={2} />;
              })}
            </g>
          );
        })}
        {ticks.map((i) => <text key={i} x={L + i * band + band / 2} y={H - 18} className="eg-axis" textAnchor="middle">{xLabel(i)}</text>)}
      </svg>
      {hi != null ? (
        <div className={'ecv-sv__tip ecv-hist__tip' + ((L + hi * band) / W > 0.6 ? ' is-flip' : '')} role="status"
          style={(L + hi * band) / W > 0.6 ? { right: `${100 - ((L + hi * band) / W) * 100 + 1}%`, top: 6 } : { left: `${((L + (hi + 1) * band) / W) * 100 + 1}%`, top: 6 }}>
          <div className="ecv-sv__date">{x[hi]}</div>
          <dl className="ecv-sv__rows">
            {series.map((s) => (
              <div key={s.key}><dt><span className="eg-swatch" data-series={s.slot} />{s.label}</dt><dd>{s.values[hi] != null ? fmt(s.values[hi]!) : '—'}</dd></div>
            ))}
          </dl>
        </div>
      ) : null}
    </div>
  );
}
