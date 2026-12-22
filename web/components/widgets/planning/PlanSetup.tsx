'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import type { PlanDoc } from '@/lib/planning-service';
import { AVG_MONTH_DAYS, weekday } from '@/lib/planning/calendar';
import { DEFAULT_SETTINGS, SEASON_FACTORS, type LimitEntry, type PlanInputs, type PlanMode, type PlanResult, type PlanSettings } from '@/lib/planning/types';
import { cap1, dLong, dShort, fmt, mLong, Num, saveFile, Seg, sgn, when } from './parts';

/** Applies an edit to the latest inputs, not to the ones last drawn: quick edits then never undo each other. */
export type Change = (part: Partial<PlanInputs> | ((now: PlanInputs) => Partial<PlanInputs>)) => void;
export interface SetupProps {
  doc: PlanDoc; plan: PlanResult; inputs: PlanInputs; change: Change;
  onUpload: () => void; onLimits: (l: LimitEntry) => Promise<string | null>; say: (t: string) => void;
}
/** The days a revision plans, in words; null when the whole month is planned. */
export const spanOf = (doc: PlanDoc) => (doc.revision?.start ? `${Number(doc.revision.start.slice(8))} to ${dShort(doc.days.at(-1)!)}` : null);
const seasonQty = (doc: PlanDoc) => Object.fromEntries((doc.skus ?? []).map((s) => [s.sku, s.season]));

export function PlanSetup(p: SetupProps) {
  const locked = p.doc.status === 'locked', prod = p.inputs.mode === 'production' && !!p.doc.skus;
  return (
    <div className="pl-stack">
      {locked ? <p className="pl-note">Level, days and buffers are frozen while the plan is locked. Limits can still change.</p> : null}
      <div className="pl-cols">
        <fieldset disabled={locked} className="eg-glass pl-card"><Level {...p} /></fieldset>
        <fieldset disabled={locked} className="eg-glass pl-card"><Calendar {...p} /></fieldset>
        <section className="eg-glass pl-card"><Limits key={JSON.stringify(p.doc.limit)} {...p} /><fieldset disabled={locked} className="pl-rule"><Settings {...p} /></fieldset></section>
      </div>
      {prod ? <Skus {...p} locked={locked} /> : null}
    </div>
  );
}

function Level({ doc, plan, inputs, change, onUpload, say }: SetupProps) {
  const from = doc.revision?.start ?? null, n = doc.days.length, pct = inputs.pct_prev ?? -10, [dir, setDir] = useState<'-' | '+'>(pct < 0 ? '-' : '+'), size = Math.abs(pct);
  const modes: [PlanMode, string, React.ReactNode, number | null, boolean][] = [
    ['season', 'Seasonality', <>{cap1(doc.season)} month. <Link href={`/planning/seasonality?year=${doc.month.slice(0, 4)}`}>Change it</Link></>, from ? null : (doc.normalMwh * SEASON_FACTORS[doc.season] * n) / AVG_MONTH_DAYS, true],
    ['production', 'Production plan by SKU', doc.skus ? 'Tonnes by SKU through the load model' : <>{doc.modelNote}. <Link href={`/planning/production?factory=${doc.id}`}>Production page</Link></>, null, !!doc.skus],
    ['pct_prev', 'Change on last month', doc.prev.mwhDay ? `${fmt(doc.prev.mwhDay, 1)} MWh a day: ${doc.prev.source.replace(/\b20\d\d-\d\d\b(?!-)/g, mLong)}` : cap1(doc.prev.source), doc.prev.mwhDay && !from ? doc.prev.mwhDay * n * (1 + pct / 100) : null, !!doc.prev.mwhDay],
  ];
  const pick = (mode: PlanMode) => change((now) => ({ mode, ...(mode === 'pct_prev' ? { pct_prev: now.pct_prev ?? pct } : {}), ...(mode === 'production' && !Object.keys(now.qty).length ? { qty: seasonQty(doc) } : {}) }));
  const f = doc.skuFile, used = inputs.mode === 'production', diff = f ? [...new Set([...Object.keys(f.qty), ...Object.keys(inputs.qty)])].filter((k) => Math.abs((f.qty[k] ?? 0) - (inputs.qty[k] ?? 0)) > 0.0006).length : 0;
  const back = (text: string) => <button type="button" className="pl-link" onClick={() => change({ mode: 'production', qty: { ...f!.qty } })}>{text}</button>;
  const segs = inputs.mw_segments, setSeg = (i: number, part: Partial<(typeof segs)[number]>) => change((now) => ({ mw_segments: now.mw_segments.map((s, j) => (j === i ? { ...s, ...part } : s)) }));
  const days = doc.days.filter((d) => !from || d >= from);
  return <>
    <h2 className="pl-h2">Consumption level</h2>
    {doc.skuPlanLost ? <p className="pl-warn">This plan was set by SKU quantities, but this factory’s SKU plan has been switched off. It now uses its seasonality level.</p> : null}
    <div className="pl-modes" role="radiogroup" aria-label="Consumption level">{modes.map(([k, t, d, v, ok]) => (
      <label key={k} className={`pl-mode${inputs.mode === k ? ' is-on' : ''}${ok ? '' : ' is-off'}`}><input type="radio" name="plan-mode" checked={inputs.mode === k} disabled={!ok} onChange={() => pick(k)} />
        <span><b>{t}</b><small>{d}</small></span><span className="pl-v">{inputs.mode === k ? `${fmt(plan.totals.loadMwh)} MWh` : v ? `${fmt(v)} MWh` : ''}</span></label>))}</div>
    {inputs.mode === 'pct_prev' ? <div className="pl-row"><Seg label="Direction" value={dir} options={[['-', 'Lower'], ['+', 'Higher']]} onPick={(k) => { setDir(k); change({ pct_prev: k === '-' ? -size : size }); }} /> by <Num value={size} max={dir === '-' ? 90 : 300} unit="%" width={96} label="Change on last month" onChange={(v) => change({ pct_prev: (dir === '-' ? -1 : 1) * (v ?? 0) })} /></div> : null}
    {doc.skus ? <div className="pl-rule"><div className="pl-split"><h3 className="pl-h3">Plant manager’s SKU plan</h3><span className="pl-row"><button type="button" className="eg-btn eg-btn--sm" onClick={() => saveFile(`sku-file?plant=${doc.id}&month=${doc.month}`).catch((e: Error) => say(e.message))}>Template</button><button type="button" className="eg-btn eg-btn--sm" onClick={onUpload}>Upload</button></span></div>
      <p className="pl-note">{!f ? (from ? `Quantities still to be made, ${spanOf(doc)}. Use this page’s template.` : 'Send the template, then upload what comes back.') : <>{f.filename}, {fmt(f.tonnes)} t, uploaded {when(f.at)} by {f.by}. {!used ? <><b>Not in use.</b> {back('Use it')}</> : diff ? <><b>{fmt(diff)} {diff === 1 ? 'quantity' : 'quantities'} changed since.</b> {back('Go back to the file')}</> : 'In use, unchanged.'}</>}</p></div> : null}
    <div className="pl-rule"><div className="pl-split"><h3 className="pl-h3">Running at a fixed MW?</h3><button type="button" className="eg-btn eg-btn--sm" disabled={segs.length >= 12} onClick={() => change((now) => ({ mw_segments: [...now.mw_segments, { mw: 0, from: null, to: null }].slice(0, 12) }))}>Add dates</button></div>
      <p className="pl-note">Overrides the level on the days you choose.{doc.connectedMw ? ` Connected load ${fmt(doc.connectedMw, 2)} MW.` : ''}</p>
      {segs.map((s, i) => {
        const wrong = !!s.from && !!s.to && s.from > s.to;
        const day = (k: 'from' | 'to', blank: string) => <label className="eg-input pl-sel"><select aria-label={k === 'from' ? 'From' : 'To'} value={s[k] ?? ''} onChange={(e) => setSeg(i, { [k]: e.target.value || null })}><option value="">{blank}</option>{days.map((d) => <option key={d} value={d}>{dLong(d)}</option>)}</select></label>;
        return <div key={i} className="pl-seglvl"><Num value={s.mw || null} max={100} unit="MW" label="Fixed level" onChange={(v) => setSeg(i, { mw: v ?? 0 })} />{day('from', from ? dShort(from) : 'First day')}{day('to', 'Last day')}<button type="button" className="eg-btn eg-btn--sm eg-btn--ghost" aria-label="Remove this level" onClick={() => change((now) => ({ mw_segments: now.mw_segments.filter((_, j) => j !== i) }))}>×</button>{wrong ? <small className="pl-bad">The first day is after the last day.</small> : null}</div>;
      })}</div>
  </>;
}

function Calendar({ doc, inputs, change }: SetupProps) {
  const off = new Set(inputs.off_days), from = doc.revision?.start ?? '', first = doc.days[0]!, last = doc.days.at(-1)!;
  const seg = (d: string) => inputs.mw_segments.filter((s) => s.mw > 0 && (s.from ?? first) <= d && d <= (s.to ?? last)).at(-1);
  const flip = (d: string) => change((now) => { const o = new Set(now.off_days); if (!o.delete(d)) o.add(d); return { off_days: [...o].sort() }; });
  return <>
    <div className="pl-split"><h2 className="pl-h2">Working days</h2><span className="pl-note">{doc.days.length - off.size} of {doc.days.length}</span></div>
    <div className="pl-cal">{['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((w) => <span key={w}>{w}</span>)}{Array.from({ length: weekday(first) }, (_, i) => <span key={i} />)}
      {doc.days.map((d) => { const o = off.has(d), kept = d < from, s = !o && !kept ? seg(d) : undefined; return <button key={d} type="button" className={o ? 'is-off' : s ? 'is-mw' : ''} disabled={kept} aria-pressed={o} title={kept ? 'Kept as bid' : undefined} aria-label={`${dLong(d)}, ${o ? 'shutdown' : s ? `working at ${s.mw} MW` : 'working'}`} onClick={() => flip(d)}>{Number(d.slice(8))}{s ? <small>{s.mw} MW</small> : null}</button>; })}</div>
    <p className="pl-note">Click a day to mark a shutdown: idle load only, no bids.</p>
  </>;
}

function Limits({ doc, plan, onLimits }: SetupProps) {
  const l = doc.limit, [noc, setNoc] = useState<number | null>(l.noc_mw ?? null), [to, setTo] = useState(l.noc_valid_to ?? ''), [cd, setCd] = useState<number | null>(l.contract_kva ?? null), [busy, setBusy] = useState(false), [note, setNote] = useState('');
  const same = noc === (l.noc_mw ?? null) && to === (l.noc_valid_to ?? '') && cd === (l.contract_kva ?? null), L = plan.limits;
  const save = async () => { setBusy(true); setNote(''); const e = await onLimits({ noc_mw: noc, noc_valid_to: to || null, contract_kva: cd }); setBusy(false); setNote(e ? `Not saved: ${e}` : ''); };
  return <>
    <h2 className="pl-h2">Limits and buffers</h2>
    <div className="pl-pair">
      <label className="pl-field">NOC<Num value={noc} max={1000} unit="MW" placeholder="Not entered" label="NOC" onChange={setNoc} /></label>
      <label className="pl-field">NOC valid to<span className="eg-input"><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></span></label>
      <label className="pl-field">Contract demand<Num value={cd} max={1e6} unit="kVA" placeholder={fmt(L.contract_kva)} label="Contract demand" onChange={setCd} /></label>
      <button type="button" className={`eg-btn eg-btn--sm pl-low${same ? '' : ' eg-btn--primary'}`} disabled={busy || same} onClick={save}>{busy ? 'Saving…' : 'Save limits'}</button>
    </div>
    {note ? <p className="pl-bad" role="alert">{note}</p> : null}
    <p className="pl-note">{L.contract_confirmed ? '' : 'Contract demand is not confirmed: enter it from the agreement. '}{doc.status === 'locked' ? 'This plan was locked with' : 'No bid goes above'} {fmt(L.block_cap_mw, 2)} MW, the lower of the NOC and contract demand × PF.</p>
  </>;
}

function Settings({ inputs, change }: SetupProps) {
  const s = inputs.settings, set = (k: keyof PlanSettings, v: number | null) => change((now) => { const o = { ...now.settings }; if (v == null) delete o[k]; else Object.assign(o, { [k]: v }); return { settings: o }; });
  const upTo = (k: 'quantity_buffer' | 'price_margin') => fmt((1 - (s[k] ?? DEFAULT_SETTINGS[k])) * 100);
  const pct = (k: 'quantity_buffer' | 'price_margin', label: string, note: string) => <label className="pl-field">{label}<Num value={s[k] == null ? null : Number((s[k]! * 100).toFixed(4))} max={90} unit="%" placeholder={String(DEFAULT_SETTINGS[k] * 100)} label={label} onChange={(v) => set(k, v == null ? null : v / 100)} /><small>{note}</small></label>;
  return <>
    <div className="pl-pair">{pct('quantity_buffer', 'Quantity buffer', `IEX up to ${upTo('quantity_buffer')}% of each bucket`)}{pct('price_margin', 'Price buffer', `Landed up to ${upTo('price_margin')}% of grid tariff`)}</div>
    <details className="pl-more" open={s.min_day_savings != null || s.fppa_pct != null || undefined}><summary>Least savings, FPPA</summary><div className="pl-pair">
      <label className="pl-field">Least savings a day<Num value={s.min_day_savings ?? null} max={1e9} unit="₹" placeholder={String(DEFAULT_SETTINGS.min_day_savings)} label="Least savings a day" onChange={(v) => set('min_day_savings', v)} /><small>After fixed IEX charges</small></label>
      <label className="pl-field">FPPA<Num value={s.fppa_pct ?? null} min={-50} max={50} unit="%" placeholder="Latest bill" label="FPPA" onChange={(v) => set('fppa_pct', v)} /><small>Blank uses the latest bill</small></label></div></details>
  </>;
}

const PAGE = 12;
function Skus({ doc, plan, inputs, change, locked }: SetupProps & { locked: boolean }) {
  const [find, setFind] = useState(''), [fam, setFam] = useState(''), [only, setOnly] = useState(false), [pg, setPg] = useState(0), skus = doc.skus!, span = spanOf(doc);
  const t = (s: (typeof skus)[number], q: number) => (q * (s.unitKg ?? 0)) / 1000, qty = inputs.qty;
  const fams = useMemo(() => {
    const m = new Map<string, { label: string; base: number; plan: number }>();
    for (const s of skus) { const v = m.get(s.family) ?? { label: s.familyLabel, base: 0, plan: 0 }; v.base += t(s, s.season); v.plan += t(s, qty[s.sku] ?? 0); m.set(s.family, v); }
    return [...m].filter(([, v]) => v.base > 0 || v.plan > 0).sort((a, b) => b[1].base - a[1].base);
  }, [skus, qty]);
  const C = plan.production?.contribution, of = (f: string) => C?.families.find((x) => x.family === f), share = (m?: number) => (C && m != null && C.totalMwh ? `${fmt((m / C.totalMwh) * 100, 1)}%` : '–'), tb = fams.reduce((a, [, v]) => a + v.base, 0), tp = fams.reduce((a, [, v]) => a + v.plan, 0);
  const rows = useMemo(() => { const q = find.trim().toLowerCase(); return skus.filter((s) => (!fam || s.family === fam) && (!only || (qty[s.sku] ?? 0) > 0) && (!q || `${s.sku} ${s.name}`.toLowerCase().includes(q))).sort((a, b) => t(b, b.season) - t(a, a.season)); }, [skus, find, fam, only, qty]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE)), at = Math.min(pg, pages - 1);
  const scale = (f: string, p: number) => change((now) => ({ qty: { ...now.qty, ...Object.fromEntries(skus.filter((s) => s.family === f).map((s) => [s.sku, Math.round((s.season * p) / 100)])) } }));
  return <>
    <fieldset disabled={locked} className="eg-glass pl-card">
      <div className="pl-split"><h2 className="pl-h2">What drives the consumption</h2>{locked ? null : <button type="button" className="eg-btn eg-btn--sm" onClick={() => change({ qty: seasonQty(doc) })}>Reset to the season’s level</button>}</div>
      <div className="ecv-table-wrap"><table className="ecv-table pl-table" style={{ minWidth: 680 }}><thead><tr><th>Family</th><th className="num">Season level, t</th><th className="num">Planned, t</th><th className="num">kWh per t</th><th className="num">MWh</th><th className="num">Share</th><th className="num">Scale</th></tr></thead>
        <tbody><tr><td>Base load (lights, utilities, idle)</td><td className="num">–</td><td className="num">–</td><td className="num">–</td><td className="num">{fmt(C?.baseMwh)}</td><td className="num">{share(C?.baseMwh)}</td><td className="num">–</td></tr>
          {fams.map(([f, v]) => <tr key={f}><td>{v.label}</td><td className="num">{fmt(v.base, 1)}</td><td className="num"><b>{fmt(v.plan, 1)}</b></td><td className="num">{fmt(of(f)?.kwhPerT)}</td><td className="num">{fmt(of(f)?.mwh, 1)}</td><td className="num">{share(of(f)?.mwh)}</td><td className="num">{v.base ? <Num value={(v.plan / v.base) * 100} digits={1} max={10_000} unit="%" width={96} label={`Scale ${v.label}`} onChange={(p) => p != null && scale(f, p)} /> : '–'}</td></tr>)}</tbody>
        <tfoot><tr><td>Total</td><td className="num">{fmt(tb, 1)}</td><td className="num">{fmt(tp, 1)}</td><td /><td className="num">{fmt(C?.totalMwh)}</td><td /><td className="num">{tb ? `${sgn((tp / tb - 1) * 100, 1)}%` : ''}</td></tr></tfoot></table></div>
      <p className="pl-note">{span ? `Quantities still to be made, ${span}. ` : ''}Starts from the average month at the {doc.season} level (×{SEASON_FACTORS[doc.season]}). {C ? `The split by family is an approximation: ${fmt(plan.days.reduce((n, d) => n + (d.kept ? 0 : d.loadMwh), 0))} MWh in the plan, ${fmt(C.totalMwh)} MWh in this split.` : ''}</p>
    </fieldset>
    <section className="eg-glass pl-card">
      <div className="pl-row pl-wrap"><h2 className="pl-h2 pl-grow">SKU quantities</h2><label className="pl-check"><input type="checkbox" checked={only} onChange={(e) => { setOnly(e.target.checked); setPg(0); }} />Only SKUs in the plan</label>
        <label className="eg-input pl-sel"><select aria-label="Family" value={fam} onChange={(e) => { setFam(e.target.value); setPg(0); }}><option value="">All families</option>{[...new Map(skus.map((s) => [s.family, s.familyLabel]))].sort((a, b) => a[1].localeCompare(b[1])).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label className="eg-input pl-find"><input type="search" placeholder="Search code or name" aria-label="Search code or name" value={find} onChange={(e) => { setFind(e.target.value); setPg(0); }} /></label></div>
      <div className="ecv-table-wrap"><table className="ecv-table pl-table" style={{ minWidth: 780 }}><thead><tr><th>SKU</th><th>Family</th><th className="num">kg per unit</th><th className="num">{span ? `Usual, ${span}` : 'Average month'}</th><th className="num">Planned units</th><th className="num">Tonnes</th></tr></thead>
        <tbody>{rows.slice(at * PAGE, at * PAGE + PAGE).map((s) => <tr key={s.sku}><td className="pl-name">{s.name.replace(/\|/g, ' | ')}<br /><span className="pl-note">{s.sku}</span></td><td>{s.familyLabel}</td><td className="num">{fmt(s.unitKg, 3)}</td><td className="num">{fmt(s.usual)}</td>
          <td className="num"><Num value={qty[s.sku] ?? 0} max={1e9} width={124} label={`Planned units, ${s.name}`} disabled={locked} changed={(qty[s.sku] ?? 0) !== s.season} onChange={(v) => change((now) => ({ qty: { ...now.qty, [s.sku]: v ?? 0 } }))} /></td><td className="num">{fmt(t(s, qty[s.sku] ?? 0), 1)}</td></tr>)}{rows.length ? null : <tr><td colSpan={6} className="pl-note">No SKU matches.</td></tr>}</tbody></table></div>
      <div className="pl-row"><span className="pl-note pl-grow">{rows.length ? `${at * PAGE + 1} to ${Math.min(rows.length, at * PAGE + PAGE)} of ${fmt(rows.length)} SKUs, ${fmt(rows.reduce((a, s) => a + t(s, qty[s.sku] ?? 0), 0), 1)} t planned` : ''}</span><button type="button" className="eg-btn eg-btn--sm" disabled={at === 0} onClick={() => setPg(at - 1)}>Previous</button><button type="button" className="eg-btn eg-btn--sm" disabled={at >= pages - 1} onClick={() => setPg(at + 1)}>Next</button></div>
    </section>
  </>;
}
