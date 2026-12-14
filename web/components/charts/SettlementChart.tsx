'use client';
import type React from 'react';
import { useId, useRef, useState } from 'react';
import { inr } from '@/lib/format';

// Energy → Settlement charts.
//   SettlementColumns: one column per ToD slot (the level the bill settles at) or per UPSLDC time period: IEX and
//     solar that met consumption and the grid left, stacked up to the consumption (dashed marker); excess IEX and
//     excess solar hatched above it in their own colours, and a band under each column naming its ToD slot.
//   SettlementProfile: the consumption month's average day, per 15-minute block: settled IEX and solar (each
//     period's units spread evenly over its blocks) stacked against the metered demand, the ToD slots shaded behind.

export interface ColumnIn {
  id: string; label: string; title: string; slot: string; hours: number;
  iexKwh: number; solarKwh: number; gridKwh: number; demandKwh: number; excessKwh: number; settledKwh: number;
  /** settled units that met demand, and the excess split IEX first */
  iexUsedKwh: number; solarUsedKwh: number; excessIexKwh: number; excessSolarKwh: number;
}

const W = 1000, H = 340, L = 66, R = 14, T = 26, B = 64;
const PW = W - L - R, PH = H - T - B;
const SLOT_LABEL: Record<string, string> = { 'off-peak': 'Off-peak', normal: 'Normal', peak: 'Peak' };
const slotLabel = (s: string) => SLOT_LABEL[s] ?? (s ? s[0]!.toUpperCase() + s.slice(1) : 'No ToD');
const energy = (kwh: number) => (Math.abs(kwh) >= 1000 ? `${inr(kwh / 1000, 2)} MWh` : `${inr(Math.round(kwh))} kWh`);
const pct = (a: number, b: number) => (b > 0 ? `${((a / b) * 100).toFixed(1)}%` : '—');
const hhmm = (block: number) => `${String(Math.floor(block / 4)).padStart(2, '0')}:${String((block % 4) * 15).padStart(2, '0')}`;

function nice(v: number): { max: number; step: number } {
  const raw = Math.max(v, 1e-6) / 4, mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  return { max: step * Math.max(1, Math.ceil((v * 1.08) / step)), step };
}

type Row = { label: string; value: string; slot?: string; line?: boolean; hatch?: boolean };

/** Hover / arrow-key reader shared by both charts. */
function Reader({ n, x, title, rows, aria, children }: {
  n: number; x: (i: number) => number; title: (i: number) => string; rows: (i: number) => Row[]; aria: string; children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [i, setI] = useState<number | null>(null);
  const pick = (clientX: number) => {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return;
    const k = Math.floor(((((clientX - box.left) / box.width) * W - L) / PW) * n);
    setI(k >= 0 && k < n ? k : null);
  };
  const leftPct = i !== null ? (x(i) / W) * 100 : 0;
  return (
    <div className="ecv-hist__plot" ref={ref} tabIndex={0} aria-label={`${aria}. Use the left and right arrow keys to read values.`}
      onMouseMove={(e) => pick(e.clientX)} onMouseLeave={() => setI(null)} onBlur={() => setI(null)}
      onTouchStart={(e) => pick(e.touches[0]!.clientX)} onTouchMove={(e) => pick(e.touches[0]!.clientX)}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight') { e.preventDefault(); setI((v) => Math.min(n - 1, (v ?? -1) + 1)); }
        if (e.key === 'ArrowLeft') { e.preventDefault(); setI((v) => Math.max(0, (v ?? n) - 1)); }
        if (e.key === 'Escape') setI(null);
      }}>
      <svg className="eg-svg ecv-hist__svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={aria}>
        {children}
        {i !== null ? <line x1={x(i)} x2={x(i)} y1={T} y2={T + PH} className="ecv-hist__guide" /> : null}
      </svg>
      {i !== null ? (
        <div className={'ecv-sv__tip ecv-hist__tip' + (leftPct > 60 ? ' is-flip' : '')} role="status"
          style={leftPct > 60 ? { right: `${100 - leftPct + 1.5}%`, top: 8 } : { left: `${leftPct + 1.5}%`, top: 8 }}>
          <div className="ecv-sv__date">{title(i)}</div>
          <dl className="ecv-sv__rows">
            {rows(i).map((r) => (
              <div key={r.label}>
                <dt>{r.line ? <span className="eg-swatch eg-swatch--line" /> : r.hatch ? <span className={`eg-swatch ecv-swatch-excess ecv-swatch-excess--${r.slot}`} />
                  : r.slot ? <span className="eg-swatch" data-series={r.slot} /> : null}{r.label}</dt>
                <dd>{r.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      ) : null}
    </div>
  );
}

function Legend({ excessIex, excessSolar }: { excessIex: boolean; excessSolar: boolean }) {
  return (
    <div className="eg-legend">
      <span><span className="eg-swatch" data-series="iex" />IEX</span>
      <span><span className="eg-swatch" data-series="solar" />Solar</span>
      <span><span className="eg-swatch" data-series="grid" />Grid</span>
      {excessIex ? <span><span className="eg-swatch ecv-swatch-excess ecv-swatch-excess--iex" />Excess IEX</span> : null}
      {excessSolar ? <span><span className="eg-swatch ecv-swatch-excess ecv-swatch-excess--solar" />Excess solar</span> : null}
      <span><span className="eg-swatch eg-swatch--line" />Consumption</span>
    </div>
  );
}

/** Columns by UPSLDC time period, or by ToD slot, with a switch between the two. */
export function SettlementColumns({ periods, slots, aria, iexRate }: { periods: ColumnIn[]; slots: ColumnIn[]; aria: string; iexRate?: number | null }) {
  const [by, setBy] = useState<'period' | 'slot'>('slot');
  const uid = useId().replace(/:/g, '');
  const cols = by === 'period' ? periods : slots;
  const n = Math.max(cols.length, 1);
  const top = Math.max(1, ...cols.map((c) => Math.max(c.demandKwh, c.settledKwh, c.iexKwh + c.solarKwh + c.gridKwh))) / 1000;
  const { max, step } = nice(top);
  const slotW = PW / n, bw = Math.max(10, Math.min(92, slotW * 0.56));
  const X = (i: number) => L + slotW * (i + 0.5);
  const Y = (mwh: number) => T + PH - (mwh / max) * PH;
  const ticks = Array.from({ length: Math.round(max / step) + 1 }, (_, k) => k * step);
  const excessIex = cols.some((c) => c.excessIexKwh > 0.5), excessSolar = cols.some((c) => c.excessSolarKwh > 0.5);

  return (
    <div className="ecv-hist">
      <div className="ecv-hist__bar">
        <Legend excessIex={excessIex} excessSolar={excessSolar} />
        <div className="eg-seg eg-seg--sm ecv-viewseg" role="group" aria-label="Group columns by">
          <button type="button" aria-pressed={by === 'slot'} onClick={() => setBy('slot')}>ToD slot</button>
          <button type="button" aria-pressed={by === 'period'} onClick={() => setBy('period')}>Time period</button>
        </div>
      </div>
      <Reader n={n} x={X} aria={aria}
        title={(i) => cols[i]!.title}
        rows={(i) => {
          const c = cols[i]!;
          return [
            { label: 'Consumption (meter)', value: energy(c.demandKwh), line: true },
            { label: 'IEX settled', value: energy(c.iexKwh), slot: 'iex' },
            { label: 'Solar settled', value: energy(c.solarKwh), slot: 'solar' },
            { label: 'Grid', value: energy(c.gridKwh), slot: 'grid' },
            ...(c.excessIexKwh > 0.5 ? [{ label: `Excess IEX${iexRate != null ? ` · ₹${inr(Math.round(c.excessIexKwh * iexRate))}` : ''}`, value: energy(c.excessIexKwh), slot: 'iex', hatch: true }] : []),
            ...(c.excessSolarKwh > 0.5 ? [{ label: 'Excess solar', value: energy(c.excessSolarKwh), slot: 'solar', hatch: true }] : []),
            { label: 'Settled share of consumption', value: pct(Math.min(c.settledKwh, c.demandKwh), c.demandKwh) },
          ];
        }}>
        <defs>
          {(['iex', 'solar'] as const).map((k) => (
            <pattern key={k} id={`${uid}-x-${k}`} width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="7" height="7" className={`f-${k} ecv-excess-bg`} />
              <line x1="0" y1="0" x2="0" y2="7" className={`s-${k} ecv-excess-line`} />
            </pattern>
          ))}
        </defs>
        <text x={L - 10} y={T - 10} className="eg-axis eg-axis--unit" textAnchor="end">MWh</text>
        {ticks.map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={Y(v)} y2={Y(v)} className={v ? 'eg-gridline' : 'eg-baseline'} />
            <text x={L - 10} y={Y(v) + 4} className="eg-axis" textAnchor="end">{inr(v, step < 1 ? 1 : 0)}</text>
          </g>
        ))}
        {cols.map((c, i) => {
          // what met consumption, the grid, then the excess hatched above consumption (IEX first, then solar)
          const parts = [
            { key: 'iex', v: c.iexUsedKwh, cls: 'f-iex ecv-hist__area' },
            { key: 'solar', v: c.solarUsedKwh, cls: 'f-solar ecv-hist__area' },
            { key: 'grid', v: c.gridKwh, cls: 'f-grid ecv-hist__area' },
            { key: 'xiex', v: c.excessIexKwh, cls: 'ecv-excess ecv-excess--iex', fill: `url(#${uid}-x-iex)` },
            { key: 'xsolar', v: c.excessSolarKwh, cls: 'ecv-excess ecv-excess--solar', fill: `url(#${uid}-x-solar)` },
          ];
          let base = 0;
          const x0 = X(i) - bw / 2;
          return (
            <g key={c.id}>
              {parts.map((p) => {
                if (p.v <= 0) return null;
                const y0 = Y(base / 1000), y1 = Y((base + p.v) / 1000); base += p.v;
                return <rect key={p.key} x={x0} y={y1} width={bw} height={Math.max(0.6, y0 - y1)} className={p.cls} fill={p.fill} />;
              })}
              {c.demandKwh > 0
                ? <line x1={x0 - 6} x2={x0 + bw + 6} y1={Y(c.demandKwh / 1000)} y2={Y(c.demandKwh / 1000)} className="ecv-tod__demand ecv-settle-chart__demand" />
                : null}
              {n <= 12 ? <text x={X(i)} y={Y(Math.max(c.demandKwh, c.settledKwh) / 1000) - 8} className="eg-axis eg-axis--strong" textAnchor="middle">
                {pct(Math.min(c.settledKwh, c.demandKwh), c.demandKwh)}</text> : null}
              <rect x={X(i) - slotW / 2 + 3} y={T + PH + 8} width={slotW - 6} height={5} rx={2.5} className={`ecv-slotband ecv-slotband--${c.slot || 'none'}`} />
              <text x={X(i)} y={T + PH + 30} className="eg-axis eg-axis--strong" textAnchor="middle">{c.label}</text>
              <text x={X(i)} y={T + PH + 47} className="eg-axis" textAnchor="middle">{slotLabel(c.slot)} · {c.hours} h</text>
            </g>
          );
        })}
      </Reader>
      <p className="ecv-chart-note eg-muted">Percent above each column: the share of its consumption met by settled IEX and solar.
        {by === 'period' ? ' The bill nets time periods within their ToD slot, so a period’s excess here can be used by another period in the same slot; the ToD slot view shows the settled excess.' : ' Excess in one ToD slot can’t be used in another.'}</p>
    </div>
  );
}

/** The consumption month's average day: settled IEX and solar (spread evenly over each period's blocks) against
 *  the metered demand, in kW per 15-minute block. Inputs are month totals per block, kWh. */
export function SettlementProfile({ demand, iex, solar, days, slotByBlock, aria }: {
  demand: number[]; iex: number[]; solar: number[]; days: number; slotByBlock: (string | null)[]; aria: string;
}) {
  const d = Math.max(days, 1);
  const kw = (kwh: number) => (kwh / d) * 4;
  const dem = demand.map(kw), ix = iex.map(kw), so = solar.map(kw);
  const top = Math.max(1, ...dem, ...ix.map((v, i) => v + so[i]!));
  const { max, step } = nice(top);
  const X = (i: number) => L + ((i + 0.5) / 96) * PW;
  const XL = (i: number) => L + (i / 96) * PW;
  const Y = (v: number) => T + PH - (v / max) * PH;
  const ticks = Array.from({ length: Math.round(max / step) + 1 }, (_, k) => k * step);
  // step areas: each block is flat across its width
  const stepArea = (lo: number[], hi: number[]) => {
    let p = '';
    for (let i = 0; i < 96; i++) p += `${i ? 'L' : 'M'}${XL(i)},${Y(hi[i]!)}L${XL(i + 1)},${Y(hi[i]!)}`;
    for (let i = 95; i >= 0; i--) p += `L${XL(i + 1)},${Y(lo[i]!)}L${XL(i)},${Y(lo[i]!)}`;
    return p + 'Z';
  };
  const zero = new Array<number>(96).fill(0);
  const ixSo = ix.map((v, i) => v + so[i]!);
  const demandPath = dem.reduce((p, v, i) => p + `${i ? 'L' : 'M'}${X(i)},${Y(v)}`, '');
  // ToD slot runs, for the shading behind
  const runs: { from: number; to: number; slot: string }[] = [];
  slotByBlock.forEach((s, i) => {
    const key = s ?? '';
    const last = runs[runs.length - 1];
    if (last && last.slot === key) last.to = i + 1; else runs.push({ from: i, to: i + 1, slot: key });
  });

  return (
    <div className="ecv-hist">
      <div className="ecv-hist__bar">
        <div className="eg-legend">
          <span><span className="eg-swatch" data-series="iex" />IEX settled</span>
          <span><span className="eg-swatch" data-series="solar" />Solar settled</span>
          <span><span className="eg-swatch eg-swatch--line" />Consumption (meter)</span>
          <span><span className="ecv-slotkey ecv-slotband--peak" />Peak</span>
          <span><span className="ecv-slotkey ecv-slotband--normal" />Normal</span>
          <span><span className="ecv-slotkey ecv-slotband--off-peak" />Off-peak</span>
        </div>
      </div>
      <Reader n={96} x={X} aria={aria}
        title={(i) => `${hhmm(i)}–${hhmm(i + 1)}${slotByBlock[i] ? ` · ${slotLabel(slotByBlock[i]!)}` : ''} · average over ${d} day${d === 1 ? '' : 's'}`}
        rows={(i) => [
          { label: 'Consumption', value: `${inr(dem[i]!)} kW`, line: true },
          { label: 'IEX settled', value: `${inr(ix[i]!)} kW`, slot: 'iex' },
          { label: 'Solar settled', value: `${inr(so[i]!)} kW`, slot: 'solar' },
          { label: 'Grid', value: `${inr(Math.max(0, dem[i]! - ixSo[i]!))} kW`, slot: 'grid' },
        ]}>
        {runs.map((r) => (
          <rect key={r.from} x={XL(r.from)} y={T} width={XL(r.to) - XL(r.from)} height={PH} className={`ecv-slotshade ecv-slotband--${r.slot || 'none'}`} />
        ))}
        <text x={L - 10} y={T - 10} className="eg-axis eg-axis--unit" textAnchor="end">kW</text>
        {ticks.map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={Y(v)} y2={Y(v)} className={v ? 'eg-gridline' : 'eg-baseline'} />
            <text x={L - 10} y={Y(v) + 4} className="eg-axis" textAnchor="end">{inr(v)}</text>
          </g>
        ))}
        <path d={stepArea(zero, ix)} className="f-iex ecv-hist__area" />
        <path d={stepArea(ix, ixSo)} className="f-solar ecv-hist__area" />
        <path d={demandPath} className="ecv-tod__demand ecv-hist__demand" fill="none" />
        {[0, 12, 24, 36, 48, 60, 72, 84, 96].map((b) => (
          <text key={b} x={XL(b)} y={T + PH + 22} className="eg-axis" textAnchor={b === 0 ? 'start' : b === 96 ? 'end' : 'middle'}>{hhmm(b)}</text>
        ))}
      </Reader>
    </div>
  );
}
