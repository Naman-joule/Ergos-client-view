'use client';

import { useMemo, useState } from 'react';
import type { PlanBlock, PlanDay, PlanResult } from '@/lib/planning/types';
import { cap1, dDay, dLong, fmt, HoverCard, mLong, nice, rs, Seg, tick, tipAt, useWidth, type Tip } from './parts';

export type DailyView = 'bid' | 'blocks' | 'met' | 'table';
const VIEWS = [['bid', 'Bid'], ['blocks', 'Blocks'], ['met', 'How it is met'], ['table', 'Table']] as const;
const MW = 250;

export function DaySummary({ d }: { d: PlanDay }) {
  return <>
    <span>Bid <b>{fmt(d.bidMwh, 1)} MWh</b> in {d.bidBlocks} blocks</span><span>Consumption {fmt(d.loadMwh, 1)}</span><span>OA solar {fmt(d.solarMwh, 1)}</span><span>Grid {fmt(d.gridMwh, 1)}</span>
    <span>Savings <b>{rs(d.savingsP50)}</b>, {rs(d.savingsP90)} if prices run high</span>
    {d.kind === 'off' ? <span className="eg-chip eg-chip--warning">Shutdown</span> : null}{d.gated ? <span className="eg-chip eg-chip--warning">Below the least savings</span> : null}{d.kept ? <span className="eg-chip">Kept as bid</span> : null}
  </>;
}

const press = (run: () => void) => ({ tabIndex: 0, role: 'button', onClick: run, onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); run(); } } });

function Bars({ r, met, day, onDay, setTip }: { r: PlanResult; met: boolean; day: string; onDay: (d: string) => void; setTip: (t: Tip | null) => void }) {
  const [ref, W] = useWidth(620), H = met ? 220 : 170, L = 38, T = 10, B = 24;
  const parts = (d: PlanDay): [number, string][] => (met ? [[d.deliveredMwh, 'var(--series-iex)'], [Math.min(d.solarMwh, d.loadMwh), 'var(--series-solar)'], [d.gridMwh, 'var(--series-grid)']] : [[d.bidMwh, 'var(--series-iex)']]);
  const mx = nice(Math.max(0.4, ...r.days.map((d) => parts(d).reduce((a, p) => a + p[0], 0)))), y = (v: number) => T + (H - T - B) * (1 - v / mx), bw = (W - L) / r.days.length, w = Math.min(24, bw * 0.68);
  return (
    <div ref={ref} className="pl-x"><svg width={W} height={H} role="group" aria-label={met ? 'Consumption by day' : 'IEX bid by day'} className="pl-svg">
      {[0, 1, 2, 3, 4].map((i) => <g key={i}><line x1={L} x2={W} y1={y((mx * i) / 4)} y2={y((mx * i) / 4)} stroke={i ? 'var(--line)' : 'var(--line-strong)'} /><text x={L - 6} y={y((mx * i) / 4) + 4} textAnchor="end">{fmt((mx * i) / 4, tick(mx))}</text></g>)}
      {r.days.map((d, i) => {
        const x = L + i * bw + (bw - w) / 2, on = d.date === day, ps = parts(d).filter((p) => p[0] > 0);
        let acc = 0;
        return (
          <g key={d.date} className="pl-hit" opacity={d.kept && !on ? 0.45 : 1} aria-pressed={on} aria-label={`${dLong(d.date)}: bid ${fmt(d.bidMwh, 1)} MWh, savings ${rs(d.savingsP50)}`} {...press(() => onDay(d.date))}
            onMouseMove={(e) => setTip(tipAt(e, dLong(d.date), [['Consumption', `${fmt(d.loadMwh, 1)} MWh`], ['IEX bid', `${fmt(d.bidMwh, 1)} MWh`], ['IEX at the meter', `${fmt(d.deliveredMwh, 1)} MWh`], ['OA solar', `${fmt(d.solarMwh, 1)} MWh`], ['Grid', `${fmt(d.gridMwh, 1)} MWh`], ['Savings', rs(d.savingsP50)]], d.kind === 'off' ? 'Shutdown' : `Level from ${d.source}${d.kept ? ', kept as bid' : ''}`))} onMouseLeave={() => setTip(null)}>
            {on ? <rect x={L + i * bw + 1} y={T} width={bw - 2} height={H - T} rx={6} fill="var(--accent-soft)" /> : null}
            {ps.map(([v, c], j) => { const y0 = y(acc) - (j ? 1.5 : 0), y1 = Math.min(y(acc + v), y0 - 0.5), k = j === ps.length - 1 ? Math.min(4, y0 - y1) : 0; acc += v; return <path key={c} d={`M${x} ${y0}V${y1 + k}q0 ${-k} ${k} ${-k}h${w - 2 * k}q${k} 0 ${k} ${k}V${y0}Z`} fill={c} />; })}
            <rect x={L + i * bw} y={T} width={bw} height={H - T} fill="transparent" /><text x={x + w / 2} y={H - 6} textAnchor="middle" className={on ? 'is-on' : ''}>{Number(d.date.slice(8))}</text>
          </g>
        );
      })}
    </svg></div>
  );
}

/** The whole month: a row per day, a cell per 15 minutes, darker for more MW. */
function BlockMap({ r, day, onDay, setTip }: { r: PlanResult; day: string; onDay: (d: string) => void; setTip: (t: Tip | null) => void }) {
  const [ref, W] = useWidth(520), L = 62, T = 20, rh = 15, w = (W - L - 14) / 96, H = T + r.days.length * rh + 4, mx = Math.max(...r.blocks.map((b) => b.mw), 0.1);
  const runs = useMemo(() => r.days.map((_, i) => {
    const out: { a: number; b: number; mw: number }[] = [];
    for (let k = 0; k < 96;) { const mw = r.blocks[i * 96 + k]!.mw; let e = k + 1; while (e < 96 && r.blocks[i * 96 + e]!.mw === mw) e++; if (mw > 0) out.push({ a: k, b: e, mw }); k = e; }
    return out;
  }), [r]);
  return (
    <div ref={ref} className="pl-x"><svg width={W} height={H} role="group" aria-label="Blocks to bid in the month" className="pl-svg">
      {Array.from({ length: 9 }, (_, i) => i * 3).map((h) => <g key={h}><line x1={L + h * 4 * w} x2={L + h * 4 * w} y1={T - 4} y2={H - 4} stroke="var(--line)" /><text x={L + h * 4 * w} y={11} textAnchor="middle">{String(h).padStart(2, '0')}:00</text></g>)}
      {r.days.map((d, i) => {
        const y = T + i * rh, on = d.date === day;
        return (
          <g key={d.date} className="pl-hit" aria-pressed={on} aria-label={`${dLong(d.date)}: ${d.bidBlocks} blocks, ${fmt(d.bidMwh, 1)} MWh`} {...press(() => onDay(d.date))} onMouseLeave={() => setTip(null)}
            onMouseMove={(e) => {
              const k = Math.floor((e.clientX - e.currentTarget.ownerSVGElement!.getBoundingClientRect().left - L) / w), b = r.blocks[i * 96 + k];
              setTip(k < 0 || k > 95 || !b ? null : tipAt(e, `${dLong(d.date)}, block ${k + 1}, ${b.time}`, [['Bid', b.mw > 0 ? `${fmt(b.mw, 1)} MW` : 'None'], ...(b.mw > 0 ? [['Highest price', `${rs(b.maxPrice)}/MWh`] as [string, string]] : []), ['Forecast price', b.p50 == null ? '–' : `${rs(b.p50 * 1000)}/MWh`], ['Consumption', `${fmt(b.loadKwh / MW, 2)} MW`]]));
            }}>
            <rect x={0} y={y} width={W} height={rh} fill={on ? 'var(--accent-soft)' : 'transparent'} /><text x={L - 8} y={y + 11} textAnchor="end" className={on ? 'is-on' : ''}>{dDay(d.date)}</text>
            {d.kind === 'off' ? <text x={L + 6} y={y + 11}>Shutdown</text> : null}
            {runs[i]!.map((q) => <rect key={q.a} x={L + q.a * w} y={y + 1.5} width={(q.b - q.a) * w} height={rh - 3} rx={2} fill="var(--series-iex)" opacity={(0.35 + (0.65 * q.mw) / mx) * (d.kept ? 0.45 : 1)} />)}
          </g>
        );
      })}
    </svg></div>
  );
}

export function Daily({ r, view, onView, day, onDay, onOpen, from }: { r: PlanResult; view: DailyView; onView: (v: DailyView) => void; day: string; onDay: (d: string) => void; onOpen: () => void; from: string | null }) {
  const [tip, setTip] = useState<Tip | null>(null), sel = r.days.find((d) => d.date === day) ?? r.days[0]!, n = r.blocks.filter((b) => b.mw > 0).length, priced = r.blocks.some((b) => b.p50 != null);
  const pale = from ? ' Pale days are kept as bid.' : '';
  return (
    <section className="eg-glass pl-card">
      <div className="pl-split"><h2 className="pl-h2">{{ bid: 'IEX bid by day', blocks: 'Blocks to bid', met: 'Consumption by day', table: 'Every day' }[view]}</h2><Seg label="Show" value={view} options={VIEWS} onPick={onView} /></div>
      {view === 'table' ? (
        <div className="ecv-table-wrap pl-tall"><table className="ecv-table pl-table" style={{ minWidth: 1060 }}>
          <thead><tr><th>Day</th><th>Level from</th>{['Consumption', 'IEX bid', 'At the meter', 'OA solar', 'Grid', 'Bid blocks', 'Peak MW', 'Savings', 'If prices high', 'If prices low'].map((h) => <th key={h} className="num">{h}</th>)}</tr></thead>
          <tbody>{r.days.map((d) => <tr key={d.date}><td className="nowrap">{dLong(d.date)}</td><td>{d.kind === 'off' ? 'Shutdown' : cap1(d.source)}{d.gated ? ' (below the least savings)' : ''}{d.kept ? ' (kept)' : ''}</td>
            {[fmt(d.loadMwh, 1), fmt(d.bidMwh, 2), fmt(d.deliveredMwh, 2), fmt(d.solarMwh, 1), fmt(d.gridMwh, 1), String(d.bidBlocks), fmt(d.peakMw, 1), rs(d.savingsP50), rs(d.savingsP90), rs(d.savingsP10)].map((v, i) => <td key={i} className="num">{v}</td>)}</tr>)}</tbody>
        </table></div>
      ) : <>
        <div className="pl-legend">{view === 'met' ? <><span><i style={{ background: 'var(--series-iex)' }} />IEX at the meter</span><span><i style={{ background: 'var(--series-solar)' }} />OA solar</span><span><i style={{ background: 'var(--series-grid)' }} />Grid</span><span>MWh. Pick a day for its details.</span></>
          : view === 'bid' ? <span>MWh at the bid point. Pick a day for its details.{pale}</span>
            : n ? <span><b>{fmt(n)} blocks</b> on {r.days.filter((d) => d.bidBlocks > 0).length} days. A row is a day, a cell is 15 minutes; darker is more MW, up to {fmt(Math.max(...r.blocks.map((b) => b.mw)), 1)}. Pick a day for its details.{pale}</span>
              : priced ? <span><b>No blocks to bid this month.</b> The table above shows what holds each bucket back.</span> : <span><b>No price forecast for {mLong(r.month)} yet</b>, so no blocks can be chosen. The consumption is ready.</span>}</div>
        {view === 'blocks' ? (n ? <BlockMap r={r} day={sel.date} onDay={onDay} setTip={setTip} /> : null) : <Bars r={r} met={view === 'met'} day={sel.date} onDay={onDay} setTip={setTip} />}
        <div className="pl-strip"><b>{dLong(sel.date)}</b><DaySummary d={sel} /><button type="button" className="eg-btn eg-btn--sm pl-end" onClick={onOpen}>Open day</button></div>
      </>}
      <HoverCard tip={tip} />
    </section>
  );
}

const L = 34, R = 18, T = 10, B = 24;
function DayFrame({ b, H, mx, label, children, setTip }: { b: PlanBlock[]; H: number; mx: number; label: string; setTip: (t: Tip | null) => void; children: (x: (k: number) => number, y: (v: number) => number, W: number) => React.ReactNode }) {
  const [ref, W] = useWidth(700), xw = (W - L - R) / 96, X = (k: number) => L + k * xw, y = (v: number) => T + (H - T - B) * (1 - v / mx), [at, setAt] = useState<number | null>(null);
  return (
    <div ref={ref} className="pl-x"><svg width={W} height={H} role="img" aria-label={label} className="pl-svg">
      {b.map((q, k) => (q.mw > 0 ? <rect key={k} x={X(k)} y={T} width={xw + 0.4} height={H - T - B} fill="var(--accent-soft)" shapeRendering="crispEdges" /> : null))}
      {[0, 1, 2, 3, 4].map((k) => <g key={k}><line x1={L} x2={W - R} y1={y((mx * k) / 4)} y2={y((mx * k) / 4)} stroke={k ? 'var(--line)' : 'var(--line-strong)'} /><text x={L - 6} y={y((mx * k) / 4) + 4} textAnchor="end">{fmt((mx * k) / 4, tick(mx))}</text></g>)}
      {Array.from({ length: 9 }, (_, i) => i * 3).map((h) => <text key={h} x={X(h * 4)} y={H - 6} textAnchor="middle">{String(h).padStart(2, '0')}:00</text>)}
      {children(X, y, W)}
      {at != null ? <line x1={X(at) + xw / 2} x2={X(at) + xw / 2} y1={T} y2={H - B} stroke="var(--ink)" strokeOpacity={0.4} /> : null}
      <rect x={L} y={T} width={W - L - R} height={H - T - B} fill="transparent" onMouseLeave={() => { setAt(null); setTip(null); }} onMouseMove={(e) => {
        const k = Math.max(0, Math.min(95, Math.floor((e.clientX - e.currentTarget.ownerSVGElement!.getBoundingClientRect().left - L) / xw))), q = b[k]!;
        setAt(k);
        // the same units as the two charts: MW at the meter, prices in ₹ per kWh (the bid sheet's ₹ per MWh after it)
        setTip(tipAt(e, `${q.time}, block ${q.block}`, [['Consumption', `${fmt(q.loadKwh / MW, 2)} MW`], ['OA solar', `${fmt(q.solarKwh / MW, 2)} MW`],
          ...(q.mw > 0 ? [['IEX bid', `${fmt(q.mw, 2)} MW`], ['IEX at the meter', `${fmt(q.deliveredKwh / MW, 2)} MW`]] as [string, string][] : [['IEX bid', 'None']] as [string, string][]),
          ['Forecast price', q.p50 == null ? 'None' : `₹${fmt(q.p50, 2)}/kWh`], ...(q.p50 == null ? [] : [['Likely range', `₹${fmt(q.p10, 2)} to ₹${fmt(q.p90, 2)}`]] as [string, string][]),
          ...(q.mw > 0 ? [['Highest price we bid', `₹${fmt(q.maxPrice / 1000, 2)}/kWh (${rs(q.maxPrice)}/MWh)`], ['Landed cost', `₹${fmt(q.landed, 2)}/kWh`]] as [string, string][] : []),
          ['Grid tariff avoided', `₹${fmt(q.avoided, 2)}/kWh`], ...(q.mw > 0 ? [['Savings', rs(q.savingsP50)]] as [string, string][] : [])],
        q.mayNotClear ? 'May not clear if prices run high' : q.bucket));
      }} />
    </svg></div>
  );
}

export function DayView({ r, day, onDay }: { r: PlanResult; day: string; onDay: (d: string) => void }) {
  const [tip, setTip] = useState<Tip | null>(null), i = Math.max(0, r.days.findIndex((d) => d.date === day)), d = r.days[i]!, b = r.blocks.slice(i * 96, i * 96 + 96);
  const load = b.map((q) => q.loadKwh / MW), sol = b.map((q) => q.solarKwh / MW), bid = b.map((q) => q.deliveredKwh / MW), cap = r.limits.block_cap_mw * r.landed.lossFactor, top = Math.max(...load, ...sol, ...bid, 0.1);
  const line = (v: number[], X: (k: number) => number, y: (v: number) => number) => v.map((q, k) => `${k ? 'V' : `M${X(0)} `}${y(q)}H${X(k + 1)}`).join('');
  const mx = nice(Math.max(top, cap <= top * 1.6 ? cap : 0) * 1.04), has = b.some((q) => q.p50 != null), maxP = b.map((q) => (q.mw > 0 ? q.maxPrice / 1000 : 0)), pm = nice(Math.max(1, ...b.map((q) => q.p90 ?? 0), ...maxP) * 1.04);
  return (
    <section className="eg-glass pl-card">
      <div className="pl-row pl-wrap"><span className="pl-row"><button type="button" className="eg-btn eg-btn--sm" aria-label="Previous day" disabled={i === 0} onClick={() => onDay(r.days[i - 1]!.date)}>‹</button><h2 className="pl-h2 pl-daytitle">{dLong(d.date)}</h2><button type="button" className="eg-btn eg-btn--sm" aria-label="Next day" disabled={i === r.days.length - 1} onClick={() => onDay(r.days[i + 1]!.date)}>›</button></span><span className="pl-strip pl-strip--bare"><DaySummary d={d} /></span></div>
      <div className="pl-legend"><b>Energy at the meter, MW</b><span><i className="line" style={{ color: 'var(--ink)' }} />Consumption</span><span><i style={{ background: 'var(--series-iex)' }} />IEX bid</span><span><i className="line" style={{ color: 'var(--series-solar)' }} />OA solar</span><span><i className="line dash" style={{ color: 'var(--ink-muted)' }} />Block limit</span></div>
      <DayFrame b={b} H={230} mx={mx} label="Consumption, OA solar and IEX bid through the day" setTip={setTip}>{(X, y, W) => <>
        {bid.map((q, k) => (q > 0 ? <rect key={k} x={X(k)} y={y(q)} width={X(1) - X(0) + 0.4} height={y(0) - y(q)} fill="var(--series-iex)" shapeRendering="crispEdges" /> : null))}
        {cap > 0 && cap <= mx ? <line x1={L} x2={W - R} y1={y(cap)} y2={y(cap)} stroke="var(--ink-muted)" strokeWidth={1.5} strokeDasharray="4 3" /> : null}
        <path d={line(sol, X, y)} fill="none" stroke="var(--series-solar)" strokeWidth={2} /><path d={line(load, X, y)} fill="none" stroke="var(--ink)" strokeWidth={2} /></>}</DayFrame>
      <div className="pl-legend"><b>Price, ₹ per kWh</b><span><i className="line" style={{ color: 'var(--series-hydro)' }} />Forecast</span><span><i style={{ background: 'var(--series-hydro)', opacity: 0.25 }} />Likely range (P10 to P90)</span><span><i className="line dash" style={{ color: 'var(--ink)' }} />Highest price we bid</span><span><i style={{ background: 'var(--accent-soft)' }} />Hours we bid</span></div>
      <DayFrame b={b} H={210} mx={pm} label="Forecast exchange price against the highest price we bid" setTip={setTip}>{(X, y) => <>
        {has ? <><path fill="var(--series-hydro)" fillOpacity={0.16} d={`${line(b.map((q) => q.p90 ?? 0), X, y)}V${y(b[95]!.p10 ?? 0)}${b.map((q, k) => `V${y(q.p10 ?? 0)}H${X(k)}`).reverse().join('')}Z`} /><path d={line(b.map((q) => q.p50 ?? 0), X, y)} fill="none" stroke="var(--series-hydro)" strokeWidth={2} /></> : null}
        <path d={line(maxP, X, y)} fill="none" stroke="var(--ink)" strokeWidth={2} strokeDasharray="5 4" /></>}</DayFrame>
      {has ? null : <p className="pl-note">There is no price forecast for this day yet.</p>}
      <HoverCard tip={tip} />
    </section>
  );
}
