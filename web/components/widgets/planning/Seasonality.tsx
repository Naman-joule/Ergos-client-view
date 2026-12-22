'use client';

import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SeasonPlant } from '@/lib/planning-factory';
import { AVG_MONTH_DAYS, monthLength } from '@/lib/planning/calendar';
import { SEASON_FACTORS as F, type SeasonChoice } from '@/lib/planning/types';
import { Ask, Dialog, FilePick, fmt, get, HoverCard, send, Seg, sgn, tipAt, upload, useOnce, useWidth, when, type Tip } from './parts';
import { Kpis } from './MonthPlan';

const MN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], NAME: Record<SeasonChoice, string> = { lean: 'Lean', normal: 'Normal', high: 'High' }, ORDER: SeasonChoice[] = ['lean', 'normal', 'high'];
const mm = (i: number) => String(i + 1).padStart(2, '0'), pct = (k: SeasonChoice) => (F[k] === 1 ? '' : ` ${sgn((F[k] - 1) * 100)}%`), sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
const near = (r: number) => (['normal', 'lean', 'high'] as const).reduce<SeasonChoice>((a, k) => (Math.abs(F[k] - r) < Math.abs(F[a] - r) - 1e-9 ? k : a), 'normal');
type Row = SeasonChoice[];
const rowOf = (c: Record<string, SeasonChoice>): Row => MN.map((_, i) => c[mm(i)] ?? 'normal');
const same = (a: Row, b: Row) => a.every((x, i) => x === b[i]);
interface Item { id: number; label: string; name: string }

/** Every factory's level for each month of a year. Factories load side by side, so one slow meter doesn't hold up the rest. */
export function Seasonality({ plants: first, plant, client, years, year: y0 }: { plants: Item[]; plant: number; client: number; years: number[]; year: number }) {
  // the page comes again from the server when the plant dropdown changes; the same client's list must not reload the grid
  const [plants] = useState(first);
  const [year, setYear] = useState(y0), [data, setData] = useState<Record<number, SeasonPlant>>({}), [bad, setBad] = useState<Record<number, string>>({}), [sel, setSel] = useState<Record<number, Row>>({});
  const [brush, setBrush] = useState<SeasonChoice>('high'), [at, setAt] = useState(plant), [error, setError] = useState(''), [busy, setBusy] = useState(false), [open, setOpen] = useState(false), [sure, setSure] = useState(false), turn = useRef(0), once = useOnce();

  const load = useCallback(async (id: number, y: number, me: number) => {
    try {
      const p = await get<SeasonPlant>(`season?plant=${id}&year=${y}`);
      if (me !== turn.current) return;
      setData((d) => ({ ...d, [id]: p })); setSel((s) => ({ ...s, [id]: s[id] ?? rowOf(p.choices) })); setBad(({ [id]: _, ...b }) => b);
    } catch (e) { if (me === turn.current) setBad((b) => ({ ...b, [id]: (e as Error).message })); }
  }, []);
  const all = useCallback((y: number) => {
    const me = ++turn.current;
    setData({}); setSel({}); setBad({}); setError('');
    // three at a time: each reads a year of 15-minute data
    const queue = plants.map((p) => p.id);
    for (let i = 0; i < 3; i++) void (async () => { for (let id = queue.shift(); id != null && me === turn.current; id = queue.shift()) await load(id, y, me); })();
  }, [plants, load]);
  useEffect(() => { all(year); return () => { turn.current++; }; }, [year, all]);

  // the factory open below the grid follows the plant dropdown, and a row picked here shows in the dropdown
  const asked = Number(useSearchParams().get('plant'));
  useEffect(() => { if (plants.some((p) => p.id === asked)) { setAt(asked); setSure(false); } }, [asked, plants]);
  const pick = (id: number) => {
    setAt(id); setSure(false);
    const u = new URLSearchParams(location.search); u.delete('factory'); u.set('plant', String(id)); history.replaceState(null, '', `${location.pathname}?${u}${location.hash}`);
  };

  const dirty = plants.filter((p) => data[p.id] && sel[p.id] && !same(sel[p.id]!, rowOf(data[p.id]!.choices))), isDirty = dirty.length > 0;
  useEffect(() => {
    if (!isDirty) return;
    const f = (e: BeforeUnloadEvent) => e.preventDefault();
    // links inside the app: another page or another client would drop the grid, so ask first
    const click = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a || a.target === '_blank' || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const u = new URL(a.href, location.href), to = u.searchParams.get('client');
      if (u.origin !== location.origin || (u.pathname === location.pathname && (!to || Number(to) === client))) return;
      if (!confirm('Discard the changes you have not saved?')) { e.preventDefault(); e.stopPropagation(); }
    };
    addEventListener('beforeunload', f); document.addEventListener('click', click, true);
    return () => { removeEventListener('beforeunload', f); document.removeEventListener('click', click, true); };
  }, [isDirty, client]);

  const ready = plants.filter((p) => data[p.id] && sel[p.id]), waiting = plants.length - ready.length - Object.keys(bad).length;
  const mwh = (p: SeasonPlant, i: number, k: SeasonChoice) => (p.normalMwh * F[k] * monthLength(`${year}-${mm(i)}`)) / AVG_MONTH_DAYS;
  const odd = (p: SeasonPlant, i: number, k: SeasonChoice) => p.hints[mm(i)] != null && near(p.hints[mm(i)]!) !== k;
  const t = useMemo(() => {
    const M = ready.map((p) => sel[p.id]!.map((k, i) => mwh(data[p.id]!, i, k))), cols = MN.map((_, i) => sum(M.map((r) => r[i]!))), ks = ready.flatMap((p) => sel[p.id]!);
    return { cols, tot: sum(cols), flat: sum(ready.map((p) => sum(MN.map((_, i) => mwh(data[p.id]!, i, 'normal'))))), n: ks.length, high: ks.filter((k) => k === 'high').length, lean: ks.filter((k) => k === 'lean').length, odd: sum(ready.map((p) => sel[p.id]!.filter((k, i) => odd(data[p.id]!, i, k)).length)) };
  }, [data, sel, year]);      // eslint-disable-line react-hooks/exhaustive-deps
  const saved = ready.map((p) => data[p.id]!).filter((p) => p.savedAt).sort((a, b) => (a.savedAt! < b.savedAt! ? 1 : -1))[0];

  const save = () => once(async () => {
    setBusy(true); setError('');
    const sent = dirty.map((p) => ({ id: p.id, choices: Object.fromEntries(sel[p.id]!.map((k, i) => [mm(i), k])), was: data[p.id]!.savedAt })), y = year, me = turn.current;
    try {
      const r = await send<{ saved: Record<string, string>; by: string }>('season', { year: y, plants: sent });
      if (me === turn.current) setData((d) => { const o = { ...d }; for (const s of sent) if (o[s.id]) o[s.id] = { ...o[s.id]!, choices: s.choices as Record<string, SeasonChoice>, savedAt: r.saved[s.id]!, savedBy: r.by }; return o; });
    } catch (e) { if (me === turn.current) setError(`Not saved: ${(e as Error).message}`); }
    setBusy(false);
  });
  const setRow = (id: number, row: Row) => setSel((s) => ({ ...s, [id]: row }));
  const cur = data[at], row = sel[at], hi = t.cols.indexOf(Math.max(...t.cols)), lo = t.cols.indexOf(Math.min(...t.cols));

  return (
    <div className="pl-page">
      <div className="pl-row pl-wrap pl-head">
        <label className="eg-input pl-sel" style={{ width: 104 }}><select aria-label="Year" value={year} onChange={(e) => { if (!isDirty || confirm('Discard the changes you have not saved?')) setYear(Number(e.target.value)); }}>{years.map((y) => <option key={y}>{y}</option>)}</select></label>
        <span className={`eg-chip ${isDirty ? 'eg-chip--warning' : saved ? 'eg-chip--accent' : ''}`} role="status">{waiting > 0 ? `Loading ${ready.length} of ${plants.length} factories` : isDirty ? 'Changes not saved' : saved ? `Saved ${when(saved.savedAt!)}${saved.savedBy ? ` by ${saved.savedBy}` : ''}` : 'Nothing saved yet: every month is Normal'}</span>
        <span className="pl-row pl-end">{isDirty ? <button type="button" className="eg-btn eg-btn--sm" disabled={busy} onClick={() => setSel(Object.fromEntries(ready.map((p) => [p.id, rowOf(data[p.id]!.choices)])))}>Undo changes</button> : null}<button type="button" className="eg-btn eg-btn--sm eg-btn--primary" disabled={!isDirty || busy} onClick={save}>{busy ? 'Saving…' : 'Save seasonality'}</button></span>
      </div>
      {error ? <div className="ecv-notice ecv-notice--negative pl-row pl-wrap" role="alert"><span className="pl-grow">{error}</span><button type="button" className="eg-btn eg-btn--sm" onClick={() => all(year)}>Reload</button></div> : null}
      {ready.length ? <Kpis items={[
        [ready.length === plants.length ? 'Planned consumption' : `Planned, ${ready.length} of ${plants.length} factories`, fmt(t.tot), 'MWh', `${sgn((t.tot / t.flat - 1) * 100, 1)}% against every month at Normal`],
        ['Busiest month', MN[hi]!, '', `${fmt(t.cols[hi])} MWh`], ['Quietest month', MN[lo]!, '', `${fmt(t.cols[lo])} MWh`],
        ['Months off Normal', fmt(t.high + t.lean), `of ${t.n}`, `${t.high} High, ${t.lean} Lean`], ['Differ from history', fmt(t.odd), 'months', 'another level is nearer the history'],
      ]} /> : null}
      <section className="eg-glass pl-card">
        <div className="pl-row pl-wrap"><h2 className="pl-h2">Set months to</h2><Seg label="Level to set" value={brush} options={ORDER.map((k) => [k, `${NAME[k]}${pct(k)}`] as const)} onPick={setBrush} /><span className="pl-note">Pick a level, then click the months. A dot marks a month where history points to another level.</span></div>
        <div className="pl-x"><table className="pl-season">
          <thead><tr><th scope="col">Factory, Normal MWh</th>{MN.map((m) => <th key={m} scope="col">{m}</th>)}<th scope="col">Year</th></tr></thead>
          <tbody>{plants.map((p) => {
            const d = data[p.id], r = sel[p.id];
            return <tr key={p.id}><th scope="row"><button type="button" className="pl-season__f" aria-pressed={p.id === at} title={p.name} onClick={() => pick(p.id)}>{p.label}<span>{d ? fmt(d.normalMwh) : ''}</span></button></th>
              {d && r ? <>{r.map((k, i) => {
                const h = d.hints[mm(i)], say = `${p.label}, ${MN[i]}: ${NAME[k]}, ${fmt(mwh(d, i, k))} MWh. ${h == null ? 'No history for this month' : `History ${sgn((h - 1) * 100)}%, nearest ${NAME[near(h)]}`}`;
                return <td key={i}><button type="button" className={`pl-season__c is-${k}${odd(d, i, k) ? ' is-odd' : ''}`} title={say} aria-label={say} onClick={() => { pick(p.id); if (k !== brush) setSel((s) => ({ ...s, [p.id]: s[p.id]!.map((x, j) => (j === i ? brush : x)) })); }}>{fmt(mwh(d, i, k))}</button></td>;
              })}<td>{fmt(sum(r.map((k, i) => mwh(d, i, k))))}</td></> : <td colSpan={13} className="pl-season__wait">{bad[p.id] ? <><span className="pl-bad">{bad[p.id]}</span> <button type="button" className="pl-link" onClick={() => { setBad(({ [p.id]: _, ...b }) => b); void load(p.id, year, turn.current); }}>Try again</button></> : 'Loading…'}</td>}</tr>;
          })}</tbody>
          {ready.length ? <tfoot><tr><th scope="row">{ready.length === plants.length ? 'All factories' : `${ready.length} loaded`}</th>{t.cols.map((c, i) => <td key={i}>{fmt(c)}</td>)}<td>{fmt(t.tot)}</td></tr></tfoot> : null}
        </table></div>
        <div className="pl-legend">{ORDER.map((k) => <span key={k}><i className={`pl-season__k is-${k}`} />{NAME[k]}{pct(k)}</span>)}<span>MWh a month, adjusted for the days in each month</span></div>
      </section>
      {cur && row ? (
        <section className="eg-glass pl-card pl-detail">
          <div className="pl-stack"><h2 className="pl-h2">{cur.name}</h2><p className="pl-note">Normal is {fmt(cur.normalMwh)} MWh a month: {cur.normalSource}. Pattern from: {cur.hintSource}.</p>
            <div className="pl-row pl-wrap"><button type="button" className="eg-btn eg-btn--sm" disabled={!Object.keys(cur.hints).length} onClick={() => setRow(at, MN.map((_, i) => (cur.hints[mm(i)] == null ? row[i]! : near(cur.hints[mm(i)]!))))}>Match history</button><button type="button" className="eg-btn eg-btn--sm" onClick={() => setRow(at, MN.map(() => 'normal'))}>Set all Normal</button><button type="button" className="eg-btn eg-btn--sm" onClick={() => setOpen(true)}>{cur.history ? 'Replace history' : 'Upload history'}</button>{cur.history ? <button type="button" className="eg-btn eg-btn--sm eg-btn--ghost" onClick={() => setSure(true)}>Remove history</button> : null}</div>
            {sure ? <Ask verb="Remove" busy={busy} onNo={() => setSure(false)} onYes={async () => { setBusy(true); setError(''); try { await send(`history?plant=${at}`, {}, 'DELETE'); await load(at, year, turn.current); } catch (e) { setError(`Not removed: ${(e as Error).message}`); } setBusy(false); setSure(false); }}><span className="pl-grow">Remove the uploaded history? Normal goes back to the bills or the meter. The file is kept.</span></Ask> : null}</div>
          <PatternChart p={cur} row={row} />
        </section>) : null}
      {open && cur ? <HistoryDialog plant={cur} onClose={() => setOpen(false)} onDone={() => load(at, year, turn.current)} /> : null}
    </div>
  );
}

function PatternChart({ p, row }: { p: SeasonPlant; row: Row }) {
  const [ref, W] = useWidth(520), [tip, setTip] = useState<Tip | null>(null), H = 168, L = 38, bw = (W - L) / 12, lim = Math.max(20, Math.ceil(Math.max(0, ...Object.values(p.hints).map((h) => Math.abs(h - 1) * 100)) / 20) * 20), y = (v: number) => 72 - (v / lim) * 58;
  return (
    <div className="pl-stack"><div className="pl-legend"><b>Level against Normal, %</b><span><i style={{ background: 'var(--series-iex)' }} />Your pick</span><span><i style={{ background: 'var(--ink)', borderRadius: '50%' }} />History</span></div>
      <div ref={ref} className="pl-x"><svg width={W} height={H} role="img" aria-label="Picked level and history by month" className="pl-svg">
        {[lim, 0, -lim].map((v) => <g key={v}><line x1={L} x2={W} y1={y(v)} y2={y(v)} stroke={v ? 'var(--line)' : 'var(--line-strong)'} /><text x={L - 6} y={y(v) + 4} textAnchor="end">{v ? sgn(v) : '0'}</text></g>)}
        {MN.map((m, i) => {
          const x = L + bw * (i + 0.5), k = row[i]!, v = (F[k] - 1) * 100, h = p.hints[mm(i)], top = Math.min(y(0), y(v));
          return <g key={m} onMouseMove={(e) => setTip(tipAt(e, m, [['Your pick', `${NAME[k]}${pct(k)}`], ['History', h == null ? 'None' : `${sgn((h - 1) * 100, 1)}%`]]))} onMouseLeave={() => setTip(null)}>
            <rect x={x - 12} y={v ? top : top - 1} width={24} height={v ? Math.abs(y(v) - y(0)) : 2} rx={v ? 2 : 0} fill="var(--series-iex)" />{h == null ? null : <circle cx={x} cy={y((h - 1) * 100)} r={5} fill="var(--ink)" stroke="var(--surface)" strokeWidth={2} />}
            <text x={x} y={H - 22} textAnchor="middle">{m}</text><text x={x} y={H - 6} textAnchor="middle" className="is-on">{h == null ? '–' : sgn((h - 1) * 100)}</text><rect x={L + bw * i} y={0} width={bw} height={H} fill="transparent" /></g>;
        })}
      </svg></div><HoverCard tip={tip} /></div>
  );
}

function HistoryDialog({ plant, onClose, onDone }: { plant: SeasonPlant; onClose: () => void; onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null), [unit, setUnit] = useState('MWh'), [rows, setRows] = useState<{ month: string; value: number }[] | null>(null), [err, setErr] = useState(''), [busy, setBusy] = useState(false), mean = rows ? sum(rows.map((r) => r.value)) / rows.length : 0, once = useOnce();
  const go = () => once(async () => { setErr(''); setBusy(true); try { setRows((await upload<{ rows: { month: string; value: number }[] }>('history', { plant: String(plant.id), unit, file: file! })).rows); onDone(); } catch (e) { setErr(`Not uploaded: ${(e as Error).message}`); } setBusy(false); });
  return (
    <Dialog title={`Upload history for ${plant.label}`} onClose={onClose}>
      <p className="pl-note">A CSV or Excel table with one column of months (2025-10 or Oct-2025) and one of values. MWh or kWh sets the Normal level and the pattern. Tonnes set the pattern only.</p>
      <FilePick onFile={(f) => { setFile(f); setErr(''); setRows(null); }} disabled={busy} />
      <label className="pl-field">Unit of the values<span className="eg-input pl-sel"><select value={unit} onChange={(e) => setUnit(e.target.value)}><option>MWh</option><option>kWh</option><option value="t">Tonnes</option></select></span></label>
      {err ? <p className="pl-bad" role="alert">{err}</p> : null}
      {rows ? <><p role="status"><b>Uploaded {rows.length} months.</b></p><div className="ecv-table-wrap pl-result"><table className="ecv-table pl-table"><thead><tr><th>Month</th><th className="num">{unit}</th><th className="num">Against average</th></tr></thead><tbody>{rows.map((r) => <tr key={r.month}><td>{r.month}</td><td className="num">{fmt(r.value, 1)}</td><td className="num">{mean ? `${sgn((r.value / mean - 1) * 100)}%` : '–'}</td></tr>)}</tbody></table></div></> : null}
      <div className="pl-row"><button type="button" className="eg-btn eg-btn--sm pl-end" onClick={onClose}>Close</button><button type="button" className="eg-btn eg-btn--sm eg-btn--primary" disabled={!file || busy || !!rows} onClick={go}>{busy ? 'Uploading…' : 'Upload'}</button></div>
    </Dialog>
  );
}
