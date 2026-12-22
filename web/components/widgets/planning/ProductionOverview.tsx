'use client';

import Link from 'next/link';
import { useEffect, useId, useMemo, useState } from 'react';
import type { ProductionState } from '@/lib/planning-factory';
import type { ProductionDetail, ProductionMonth } from '@/lib/planning/production-view';
import { MIN_TEST_MONTHS, WAPE_GATE } from '@/lib/planning/types';
import { cap1, dLong, fmt, get, HoverCard, mShort, nice, Seg, tick, tipAt, useWidth, type Tip } from './parts';

interface Item { id: number; label: string; name: string }
// one colour per family, in a fixed order; "Other" is grey
const FAM: Record<string, string> = {
  NAMKEEN_MIXTURE: '#1F4E99', NAMKEEN_SEV_BHUJIA: '#E39A2D', NAMKEEN_BOONDI: '#12723A', NAMKEEN_DAL: '#C2569A', SWEETS_MITHAI: '#6E55C4',
  BAKERY_CAKE: '#8A7400', FROZEN: '#1C78AE', NAMKEEN_SNACK_OTHER: '#B5533C', PACK_COMBO: '#4F7C78', OTHER: '#9AA5A1',
};
const mLabel = (m: string, i: number) => `${mShort(m)}${!i || m.endsWith('-01') ? ` ${m.slice(2, 4)}` : ''}`;
const sum = (a: readonly number[]) => a.reduce((x, y) => x + y, 0);

interface Series { label: string; color: string; values: (number | null)[] }
/** Vertical bars by month, stacked when there are several series; hatched months are drawn as such. */
function MonthBars({ months, series, h, label, labels, hatch, tip }: { months: string[]; series: Series[]; h: number; label: string; labels?: boolean; hatch?: boolean[]; tip: (i: number) => Tip['rows'] | { rows: Tip['rows']; note?: string } }) {
  const [ref, W] = useWidth(260), [t, setT] = useState<Tip | null>(null), pid = useId().replace(/:/g, '');
  const L = 46, T = labels ? 18 : 10, B = 22, bw = (W - L) / Math.max(months.length, 1), w = Math.min(38, bw * 0.62);
  const tot = months.map((_, i) => sum(series.map((s) => Math.max(0, s.values[i] ?? 0)))), mx = nice(Math.max(...tot, 1)), y = (v: number) => T + (h - T - B) * (1 - v / mx);
  return (
    <div ref={ref} className="pl-x"><svg width={W} height={h} role="img" aria-label={label} className="pl-svg">
      <defs><pattern id={pid} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="var(--surface)" /><line x1="0" y1="0" x2="0" y2="6" stroke="var(--series-iex)" strokeWidth="2" /></pattern></defs>
      {[0, 1, 2, 3, 4].map((k) => (labels && k ? null : <g key={k}><line x1={L} x2={W} y1={y((mx * k) / 4)} y2={y((mx * k) / 4)} stroke={k ? 'var(--line)' : 'var(--line-strong)'} />{labels ? null : <text x={L - 6} y={y((mx * k) / 4) + 4} textAnchor="end">{fmt((mx * k) / 4, tick(mx))}</text>}</g>))}
      {months.map((m, i) => {
        const x = L + bw * i + (bw - w) / 2, on = series.filter((s) => (s.values[i] ?? 0) > 0);
        let acc = 0;
        return (
          <g key={m} onMouseMove={(e) => { const r = tip(i); setT(Array.isArray(r) ? tipAt(e, `${mShort(m)} ${m.slice(0, 4)}`, r) : tipAt(e, `${mShort(m)} ${m.slice(0, 4)}`, r.rows, r.note)); }} onMouseLeave={() => setT(null)}>
            {on.map((s, j) => {
              const v = s.values[i]!, y0 = y(acc) - (j ? 1.5 : 0), y1 = Math.min(y(acc + v), y0 - 0.5), r = j === on.length - 1 ? Math.min(4, y0 - y1) : 0;
              acc += v;
              return <path key={s.label} d={`M${x} ${y0}V${y1 + r}q0 ${-r} ${r} ${-r}h${w - 2 * r}q${r} 0 ${r} ${r}V${y0}Z`} fill={hatch?.[i] ? `url(#${pid})` : s.color} stroke={hatch?.[i] ? 'var(--series-iex)' : 'none'} />;
            })}
            {labels && acc ? <text x={x + w / 2} y={y(acc) - 5} textAnchor="middle">{fmt(acc)}</text> : null}
            <text x={x + w / 2} y={h - 5} textAnchor="middle">{mLabel(m, i)}</text>
            <rect x={L + bw * i} y={T} width={bw} height={h - T} fill="transparent" />
          </g>
        );
      })}
    </svg><HoverCard tip={t} /></div>
  );
}

/** Each day's tonnes against its meter, with the fitted line. */
function Scatter({ d }: { d: ProductionDetail }) {
  const [ref, W] = useWidth(300), [t, setT] = useState<Tip | null>(null), k = d.summary.link, pts = d.points;
  const H = 260, L = 44, T = 20, B = 36, R = 14, mx = nice(Math.max(1, ...pts.map((p) => p.t))), my = nice(Math.max(1, ...pts.map((p) => p.mwh)));
  const x = (v: number) => L + ((W - L - R) * v) / mx, y = (v: number) => T + (H - T - B) * (1 - v / my), end = Math.max(0, ...pts.filter((p) => p.ok).map((p) => p.t));
  return (
    <div ref={ref} className="pl-x"><svg width={W} height={H} role="img" aria-label="Daily tonnes against the daily meter" className="pl-svg">
      {[0, 1, 2, 3, 4].map((i) => <g key={i}><line x1={L} x2={W - R} y1={y((my * i) / 4)} y2={y((my * i) / 4)} stroke={i ? 'var(--line)' : 'var(--line-strong)'} /><text x={L - 6} y={y((my * i) / 4) + 4} textAnchor="end">{fmt((my * i) / 4, tick(my))}</text><text x={x((mx * i) / 4)} y={H - 20} textAnchor="middle">{fmt((mx * i) / 4, tick(mx))}</text></g>)}
      <text x={4} y={11}>Meter, MWh a day</text><text x={W - R} y={H - 4} textAnchor="end">Production, t a day</text>
      {[...pts].sort((a, b) => Number(a.ok) - Number(b.ok)).map((p) => (
        <circle key={p.d} cx={x(p.t)} cy={y(p.mwh)} r={3.5} fill={p.ok ? 'var(--series-iex)' : 'var(--surface)'} fillOpacity={p.ok ? 0.6 : 1} stroke={p.ok ? 'none' : 'var(--ink-muted)'} strokeOpacity={0.7}
          onMouseMove={(e) => setT(tipAt(e, `${dLong(p.d)} ${p.d.slice(0, 4)}`, [['Production', `${fmt(p.t, 1)} t`], ['Meter', `${fmt(p.mwh, 1)} MWh`], ...(k ? [['Fitted line', `${fmt((k.base + k.slope * p.t) / 1000, 1)} MWh`] as [string, string]] : [])], p.ok ? undefined : 'Meter not trusted that day: left out of the fit'))} onMouseLeave={() => setT(null)} />
      ))}
      {k && end ? <line x1={x(0)} x2={x(end)} y1={y(k.base / 1000)} y2={y((k.base + k.slope * end) / 1000)} stroke="var(--ink)" strokeWidth={2} pointerEvents="none" /> : null}
    </svg><HoverCard tip={t} /></div>
  );
}

export function Overview({ d, label }: { d: ProductionDetail; label: string }) {
  const [view, setView] = useState<'chart' | 'table'>('chart'), F = d.families, col = (i: number) => sum(F.series.map((s) => s.values[i]!)), k = d.summary.link;
  if (!d.months.length) return <section className="eg-glass pl-card"><p className="pl-body">No production history for {label} yet. Send its manager the template from Upload and test.</p></section>;
  const M = d.months.map((r) => r.month), meterTip = (r: ProductionMonth) => ({
    rows: [['Meter', `${fmt(r.mwh, 1)} MWh`], ['Days', String(r.days)], ['Meter against the bill', r.billPct == null ? 'No bill yet' : `${fmt(r.billPct * 100)}%`]] as Tip['rows'],
    note: r.untrusted ? `${r.untrusted} of ${r.days} days not trusted${r.untrusted > r.days / 2 ? ': hatched, left out of the model' : ''}` : 'Every day trusted',
  });
  return <>
    <div className="pl-cols">
      <section className="eg-glass pl-card">
        <div className="pl-split"><h2 className="pl-h2">Tonnes by family</h2><Seg label="Show" value={view} options={[['chart', 'Chart'], ['table', 'Table']] as const} onPick={setView} /></div>
        {view === 'chart' ? <>
          <div className="pl-legend">{F.series.map((s) => <span key={s.key}><i style={{ background: FAM[s.key] ?? FAM.OTHER }} />{s.label} <b>{fmt(sum(s.values))} t</b></span>)}</div>
          <MonthBars months={F.months} h={250} label="Tonnes by family and month" series={F.series.map((s) => ({ label: s.label, color: FAM[s.key] ?? FAM.OTHER!, values: s.values }))}
            tip={(i) => [...F.series.filter((s) => s.values[i]! > 0).map((s) => [s.label, `${fmt(s.values[i], 1)} t`] as [string, string]), ['Total', `${fmt(col(i))} t`]]} />
        </> : (
          <div className="ecv-table-wrap"><table className="ecv-table pl-table" style={{ minWidth: 240 + F.months.length * 62 }}>
            <thead><tr><th>Tonnes</th>{F.months.map((m, i) => <th key={m} className="num">{mLabel(m, i)}</th>)}<th className="num">Total</th></tr></thead>
            <tbody>{F.all.map((r) => <tr key={r.label}><td className="nowrap">{r.label}</td>{r.values.map((v, i) => <td key={i} className="num">{fmt(v)}</td>)}<td className="num"><b>{fmt(sum(r.values))}</b></td></tr>)}
              <tr><td><b>Total</b></td>{F.months.map((_, i) => <td key={i} className="num"><b>{fmt(col(i))}</b></td>)}<td className="num"><b>{fmt(sum(F.months.map((_, i) => col(i))))}</b></td></tr></tbody>
          </table></div>
        )}
        <p className="pl-note">Families are read from the product names. Not yet assigned and the small families are counted in Other.</p>
      </section>
      <section className="eg-glass pl-card">
        <h2 className="pl-h2">Production and meter by month</h2>
        <p className="pl-note">Hatched: the meter was not trusted for more than half the month. Those days are left out of the model.</p>
        <h3 className="pl-h3">Production, t</h3>
        <MonthBars months={M} h={130} labels label="Production by month, tonnes" series={[{ label: 'Production', color: 'var(--series-solar)', values: d.months.map((r) => r.tonnes) }]}
          tip={(i) => [['Production', d.months[i]!.tonnes == null ? 'No production data' : `${fmt(d.months[i]!.tonnes, 1)} t`]]} />
        <h3 className="pl-h3">Meter, MWh</h3>
        <MonthBars months={M} h={130} labels label="Meter by month, MWh" series={[{ label: 'Meter', color: 'var(--series-iex)', values: d.months.map((r) => r.mwh) }]} hatch={d.months.map((r) => r.untrusted > r.days / 2)} tip={(i) => meterTip(d.months[i]!)} />
      </section>
    </div>
    <section className="eg-glass pl-card pl-row pl-wrap" style={{ alignItems: 'flex-start', gap: '16px 32px' }}>
      <div style={{ flex: '1 1 240px' }}>
        <h2 className="pl-h2">Does production explain the meter?</h2>
        <p className="pl-body">{k ? `Each tonne adds about ${fmt(k.slope)} kWh on a base of ${fmt(k.base / 1000, 1)} MWh a day. ${k.r >= 0.7 ? 'The day’s tonnes follow the meter closely' : k.r >= 0.4 ? 'The day’s tonnes follow the meter only loosely' : 'The day’s tonnes hardly follow the meter'} (r ${fmt(k.r, 2)} over ${k.n} days).` : `Not enough days with both production and a trusted meter to tell (${d.summary.trusted}; at least 10 are needed).`}</p>
        <div className="pl-legend" style={{ flexDirection: 'column', alignItems: 'flex-start' }}>
          <span><i style={{ background: 'var(--series-iex)', borderRadius: '50%' }} />Trusted day{k ? ` (${k.n} in the fit)` : ''}</span>
          <span><i style={{ border: '1.5px solid var(--ink-muted)', borderRadius: '50%' }} />Meter not trusted, left out</span>
          <span><i className="line" style={{ color: 'var(--ink)' }} />Fitted line</span>
        </div>
        <p className="pl-note">The Month plan uses the monthly test on Upload and test, not this line.</p>
      </div>
      <div style={{ flex: '999 1 520px', minWidth: 0 }}><Scatter d={d} /></div>
    </section>
  </>;
}

type SortKey = 'sku' | 'name' | 'family' | 'unitKg' | 'qty' | 't' | 'rows' | 'last' | 'how';
const COLS: [SortKey, string, boolean][] = [['sku', 'Code', false], ['name', 'Name', false], ['family', 'Family', false], ['unitKg', 'kg per unit', true], ['qty', 'Quantity', true], ['t', 'Tonnes', true], ['rows', 'Lines', true], ['last', 'Seen', false], ['how', 'Weight from', false]];
const PER = 15;
export function Skus({ d }: { d: ProductionDetail }) {
  const [q, setQ] = useState(''), [fam, setFam] = useState(''), [sort, setSort] = useState<[SortKey, number]>(['t', -1]), [page, setPage] = useState(0);
  const fams = useMemo(() => [...new Set(d.skus.map((s) => s.family))].sort(), [d]);
  const rows = useMemo(() => {
    const k = q.trim().toLowerCase(), [key, dir] = sort;
    return d.skus.filter((s) => (!fam || s.family === fam) && (!k || `${s.sku} ${s.name}`.toLowerCase().includes(k)))
      .sort((a, b) => { const x = a[key] ?? -1, y = b[key] ?? -1; return (x > y ? 1 : x < y ? -1 : 0) * dir; });
  }, [d, q, fam, sort]);
  const pages = Math.max(1, Math.ceil(rows.length / PER)), p = Math.min(page, pages - 1), shown = rows.slice(p * PER, p * PER + PER);
  const by = (k: SortKey, num: boolean) => { setSort(([s, dir]) => [k, s === k ? -dir : num ? -1 : 1]); setPage(0); };
  return (
    <section className="eg-glass pl-card">
      <div className="pl-row pl-wrap"><h2 className="pl-h2 pl-grow">SKUs</h2>
        <label className="eg-input" style={{ flex: '0 1 260px' }}><input type="search" value={q} placeholder="Search code or name" aria-label="Search code or name" onChange={(e) => { setQ(e.target.value); setPage(0); }} /></label>
        <label className="eg-input pl-sel" style={{ flex: '0 1 210px' }}><select aria-label="Family" value={fam} onChange={(e) => { setFam(e.target.value); setPage(0); }}><option value="">All families</option>{fams.map((f) => <option key={f}>{f}</option>)}</select></label></div>
      <div className="ecv-table-wrap"><table className="ecv-table pl-table" style={{ minWidth: 1000 }}>
        <thead><tr>{COLS.map(([k, l, num]) => <th key={k} className={num ? 'num' : ''} aria-sort={sort[0] === k ? (sort[1] > 0 ? 'ascending' : 'descending') : undefined}><button type="button" className="pl-link" onClick={() => by(k, num)}>{l}{sort[0] === k ? (sort[1] > 0 ? ' ↑' : ' ↓') : ''}</button></th>)}</tr></thead>
        <tbody>{shown.map((s) => <tr key={s.sku}><td className="nowrap"><code>{s.sku}</code></td><td>{s.name.replace(/\|/g, ' | ')}</td><td className="nowrap">{s.family}</td><td className="num">{fmt(s.unitKg, 3)}</td><td className="num nowrap">{fmt(s.qty)} {s.uom}</td><td className="num"><b>{fmt(s.t, 1)}</b></td><td className="num">{s.rows}</td><td className="nowrap">{s.first === s.last ? s.first : `${s.first} to ${s.last}`}</td><td>{s.how}</td></tr>)}
          {shown.length ? null : <tr><td colSpan={9}>No SKU matches.</td></tr>}</tbody>
      </table></div>
      <div className="pl-row pl-wrap"><span className="pl-note pl-grow">{rows.length ? `${fmt(p * PER + 1)} to ${fmt(Math.min(rows.length, p * PER + PER))} of ${fmt(rows.length)}, ${fmt(sum(rows.map((s) => s.t)), 1)} t` : ''}</span>
        <button type="button" className="eg-btn eg-btn--sm" disabled={!p} onClick={() => setPage(p - 1)}>Previous</button><button type="button" className="eg-btn eg-btn--sm" disabled={p >= pages - 1} onClick={() => setPage(p + 1)}>Next</button></div>
    </section>
  );
}

/** Where a factory stands, and the one thing to do next. */
export function readiness(s: ProductionState): { status: string; tone: 'accent' | 'warning' | 'negative' | ''; why: string; next: string } {
  const t = s.test, meter = s.rows && s.summary.meterSuspect ? ' Its meter has not matched the bill or its usual level on most of the last 14 days.' : '';
  if (!s.rows) return { status: 'No production history', tone: 'negative', why: `Planned from its seasonality level.${meter}`, next: 'Send the production template' };
  if (!t) return { status: 'Not enough history', tone: 'warning', why: `${cap1(s.why ?? 'there is not enough history to test')}.${meter}`, next: s.summary.meterSuspect ? 'Check the meter, then send more history' : 'Send more production history' };
  if (s.on) return t.passes || s.decided?.approved ? { status: 'SKU plans on', tone: 'accent', why: `${cap1(t.why)}.${s.decided?.approved ? ' The error was accepted.' : ''}${meter}`, next: meter ? 'Check the meter' : 'Nothing' }
    : { status: 'On, error not accepted', tone: 'warning', why: `${cap1(t.why)}.${meter}`, next: 'Accept the error or switch it off' };
  if (!s.canSwitch) return { status: 'Testing', tone: 'warning', why: `${cap1(t.why)}.${meter}`, next: `Wait for ${MIN_TEST_MONTHS} test months` };
  return t.passes ? { status: 'Ready', tone: 'accent', why: `${cap1(t.why)}.${meter}`, next: 'Switch SKU plans on' }
    : { status: `Above ${WAPE_GATE * 100}%`, tone: 'warning', why: `${cap1(t.why)}.${meter}`, next: 'Review the test months' };
}

export function Readiness({ plants, current, client }: { plants: Item[]; current: number; client: number }) {
  const [got, setGot] = useState<Record<number, ProductionState | string>>({});
  useEffect(() => {
    let live = true;
    const queue = plants.map((p) => p.id);
    // three at a time: each reads a year of meter data
    const next = async (): Promise<void> => {
      const id = queue.shift(); if (id == null || !live) return;
      try { const s = await get<ProductionState>(`production?plant=${id}`); if (live) setGot((g) => ({ ...g, [id]: s })); } catch (e) { if (live) setGot((g) => ({ ...g, [id]: (e as Error).message })); }
      return next();
    };
    void Promise.all([next(), next(), next()]);
    return () => { live = false; };
  }, [plants]);
  return (
    <section className="eg-glass pl-card">
      <h2 className="pl-h2">What each factory still needs</h2>
      <div className="ecv-table-wrap"><table className="ecv-table pl-table" style={{ minWidth: 980 }}>
        <thead><tr><th>Factory</th><th>Status</th><th>Production history</th><th className="num">Trusted days</th><th className="num">Link to meter, r</th><th>Test</th><th style={{ width: '30%' }}>Why</th><th>Next step</th></tr></thead>
        <tbody>{plants.map((p) => {
          const s = got[p.id], name = <Link href={`/planning/production?client=${client}&plant=${p.id}#ready`} className="pl-link" aria-current={p.id === current ? 'page' : undefined}><b>{p.label}</b></Link>;
          if (s == null) return <tr key={p.id}><td>{name}</td><td colSpan={7} className="pl-note">Loading…</td></tr>;
          if (typeof s === 'string') return <tr key={p.id}><td>{name}</td><td colSpan={7} className="pl-bad">{s}</td></tr>;
          const r = readiness(s), worst = s.test?.months.length ? Math.max(...s.test.months.map((m) => m.wape)) : null;
          return <tr key={p.id}><td>{name}</td><td><span className={`eg-chip${r.tone ? ` eg-chip--${r.tone}` : ''}`}>{r.status}</span></td>
            <td className="nowrap">{s.rows ? `${fmt(s.summary.days)} days, ${fmt(s.summary.tonnes)} t` : 'None'}</td><td className="num">{s.rows ? fmt(s.summary.trusted) : '–'}</td>
            <td className="num">{s.summary.link ? fmt(s.summary.link.r, 2) : '–'}</td><td className="nowrap">{s.test?.months.length ? `${s.test.months.length} months, worst ${fmt(worst! * 100, 1)}%` : '–'}</td>
            <td>{r.why}</td><td>{r.next}</td></tr>;
        })}</tbody>
      </table></div>
    </section>
  );
}
