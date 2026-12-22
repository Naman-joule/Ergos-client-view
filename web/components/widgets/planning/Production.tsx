'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProductionState } from '@/lib/planning-factory';
import type { ProductionFile } from '@/lib/planning/history-file';
import { MIN_TEST_MONTHS, WAPE_GATE } from '@/lib/planning/types';
import type { ProductionDetail } from '@/lib/planning/production-view';
import { Kpis } from './MonthPlan';
import { Overview, readiness, Readiness, Skus } from './ProductionOverview';
import { cap1, dLong, Dialog, FilePick, fmt, get, Lines, mLong, saveFile, Seg, send, upload, useOnce, when } from './parts';

interface Item { id: number; label: string; name: string }
type Check = Omit<ProductionFile, 'rows' | 'skus'> & { skus: number; replaces: number };
const full = (d: string) => `${dLong(d)} ${d.slice(0, 4)}`;

/** A factory's daily production: the file that asks for it, the upload, the test on it, and the switch for SKU plans. */
type Tab = 'overview' | 'skus' | 'ready' | 'setup';
const TABS = [['overview', 'Overview'], ['skus', 'SKUs'], ['ready', 'Factory readiness'], ['setup', 'Upload and test']] as const;
export function Production({ plants, plant: p0, client }: { plants: Item[]; plant: number; client: number }) {
  const [tab, setTabState] = useState<Tab>('overview'), [detail, setDetail] = useState<ProductionDetail | null>(null), [dErr, setDErr] = useState('');
  const setTab = (t: Tab) => { setTabState(t); history.replaceState(null, '', `${location.pathname}${location.search}#${t}`); };
  useEffect(() => { const h = location.hash.slice(1); if (TABS.some(([k]) => k === h)) setTabState(h as Tab); }, []);
  const [at, setAt] = useState(p0), [s, setS] = useState<ProductionState | null>(null), [error, setError] = useState(''), [note, setNote] = useState(''), [open, setOpen] = useState(false), [reason, setReason] = useState(''), [busy, setBusy] = useState(''), turn = useRef(0), once = useOnce();
  const load = useCallback(async (id: number, keep = false) => {
    const me = ++turn.current;
    setAt(id); setError(''); setReason(''); if (!keep) { setS(null); setNote(''); }
    const u = new URLSearchParams(location.search); u.delete('factory'); u.set('plant', String(id)); history.replaceState(null, '', `${location.pathname}?${u}${location.hash}`);
    try { const r = await get<ProductionState>(`production?plant=${id}`); if (me === turn.current) setS(r); } catch (e) { if (me === turn.current) setError((e as Error).message); }
    setDetail(null); setDErr('');
    try { const d = await get<ProductionDetail>(`production?plant=${id}&detail=1`); if (me === turn.current) setDetail(d); } catch (e) { if (me === turn.current) setDErr((e as Error).message); }
  }, []);
  useEffect(() => { void load(p0); return () => { turn.current++; }; }, [p0, load]);

  const run = (what: string, f: () => Promise<void>) => once(async () => { setBusy(what); setError(''); setNote(''); const me = turn.current; try { await f(); } catch (e) { if (me === turn.current) setError((e as Error).message); } setBusy(''); });
  const flip = (enabled: boolean) => run('switch', async () => { const me = turn.current, r = await send<ProductionState>('production', { plant: at, enabled, reason }, 'PUT'); if (me === turn.current) { setS(r); setReason(''); setNote(enabled ? 'SKU plans are on for this factory.' : 'SKU plans are off for this factory.'); } });
  const label = plants.find((p) => p.id === at)!.label, t = s?.test, over = t ? t.months.filter((m) => m.wape > WAPE_GATE).length : 0, open8 = !!s?.on && !!t && !t.passes && !s.decided?.approved;
  return (
    <div className="pl-page">
      <div className="pl-row pl-wrap pl-head">{s ? <span className={`eg-chip ${s.on ? 'eg-chip--accent' : ''}`}>{s.on ? 'SKU plans on' : 'SKU plans off'}</span> : null}<span className="pl-note" role="status">{note}</span>
        <span className="pl-row pl-end"><button type="button" className="eg-btn eg-btn--sm" disabled={!!busy} onClick={() => run('template', () => saveFile(`production?plant=${at}&template=1`))}>{busy === 'template' ? 'Building…' : 'Download template'}</button><button type="button" className="eg-btn eg-btn--sm eg-btn--primary" disabled={!s || !!busy} onClick={() => setOpen(true)}>Upload production history</button></span></div>
      {error ? <div className="ecv-notice ecv-notice--negative pl-row pl-wrap" role="alert"><span className="pl-grow">{error}</span>{s ? null : <button type="button" className="eg-btn eg-btn--sm" onClick={() => load(at)}>Try again</button>}</div> : null}
      {s && detail ? <Kpis items={[
        ['Production', `${fmt(detail.summary.tonnes)} t`, '', detail.from ? `${full(detail.from)} to ${full(detail.to!)}` : 'No production history'],
        ['SKUs made', fmt(detail.skus.length), '', detail.top ? `${detail.top.split('|')[0]!.trim()} is the largest` : '–'],
        ['Energy per tonne', fmt(detail.summary.link?.slope), 'kWh', 'on top of the base load'],
        ['Base load', fmt(detail.summary.link && detail.summary.link.base / 1000, 1), 'MWh a day', 'used with no production'],
        ['Status', readiness(s).status, '', `Next: ${readiness(s).next}`, 'text'],
      ]} /> : null}
      <Seg label="Sections" value={tab} options={TABS} onPick={setTab} />
      {tab === 'ready' ? <Readiness plants={plants} current={at} client={client} /> : null}
      {tab === 'overview' || tab === 'skus' ? (detail ? (tab === 'overview' ? <Overview d={detail} label={label} /> : <Skus d={detail} />)
        : dErr ? <div className="ecv-notice ecv-notice--negative" role="alert">{dErr}</div> : <div className="eg-glass pl-card pl-wait" aria-busy="true">Loading…</div>) : null}
      {tab !== 'setup' ? null : s ? <div className="pl-cols">
        <section className="eg-glass pl-card"><h2 className="pl-h2">1. Production history</h2>
          <p className="pl-body">{s.rows ? <><b>{fmt(s.rows)} lines</b>, {full(s.from!)} to {full(s.to!)}.</> : <>No production history yet. Send {label} the template: it asks for the days its meter can be trusted.</>}</p>
          <p className="pl-note">With it, the tool learns how many units each tonne takes, so next month’s SKU plan can set the consumption and the blocks to bid.</p>
          {s.uploads.length ? <><h3 className="pl-h3">Uploads</h3><ul className="pl-checks">{s.uploads.map((u) => <li key={u.id}><span><b>{u.filename}</b><small>{u.at} by {u.by}{u.summary.days ? `. ${fmt(u.summary.days)} days, ${fmt(u.summary.tonnes)} t` : ''}</small></span></li>)}</ul></> : null}</section>
        <section className="eg-glass pl-card"><h2 className="pl-h2">2. Test by month</h2>
          {t && t.months.length ? <>
            <p className="pl-body">Each month was forecast from the months before it, then compared with the meter.</p>
            <div className="ecv-table-wrap"><table className="ecv-table pl-table"><thead><tr><th>Month</th><th className="num">Days</th><th className="num">Error</th><th>Limit {WAPE_GATE * 100}%</th></tr></thead><tbody>{t.months.map((m) => <tr key={m.month}><td>{mLong(m.month)}</td><td className="num">{m.days}</td><td className="num">{fmt(m.wape * 100, 1)}%</td><td><span className={`eg-chip eg-chip--${m.wape > WAPE_GATE ? 'negative' : 'accent'}`}>{m.wape > WAPE_GATE ? 'Above' : 'Within'}</span></td></tr>)}</tbody></table></div>
            <p className="pl-note">{t.passes ? 'Every month is within the limit.' : `${cap1(t.why ?? '')}.`}</p></>
            : <p className="pl-body">{s.rows ? `${cap1(t?.why ?? s.why ?? 'There is not enough history to test')}.` : 'The test runs as soon as a history is uploaded.'} It needs {MIN_TEST_MONTHS} test months, after two months to learn from.</p>}</section>
        <section className="eg-glass pl-card"><h2 className="pl-h2">3. SKU plans</h2>
          <p className="pl-body">{s.on ? 'On: SKU quantities can set this factory’s consumption in the Month plan.' : 'Off: this factory is planned from its seasonality level.'}</p>
          {s.decided ? <p className="pl-note">{s.decided.enabled ? 'Switched on' : 'Switched off'}{s.decided.by ? ` by ${s.decided.by}` : ''}, {when(s.decided.at)}.{s.decided.approved ? ' The test error was accepted.' : ''}{s.decided.reason ? ` ${s.decided.reason}` : ''}</p> : null}
          {s.canSwitch && (!s.on || open8) ? <form className="pl-stack" onSubmit={(e) => { e.preventDefault(); void flip(true); }}>
              {t!.passes ? null : <><p className="pl-warn">{over} of {t!.months.length} test months {over === 1 ? 'is' : 'are'} above {WAPE_GATE * 100}%{s.on ? ', and nobody has accepted that yet' : ''}. Bids from this factory’s SKU plan can be that far off. {s.on ? 'Accepting it' : 'Switching it on'} records your name and reason.</p><label className="pl-field">Why do you accept it?<span className="eg-input"><input required maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></span></label></>}
              <button className={`eg-btn eg-btn--sm pl-self${s.on ? '' : ' eg-btn--primary'}`} disabled={!!busy}>{s.on ? 'Accept the error' : 'Switch on'}</button></form> : null}
          {s.on ? <button type="button" className="eg-btn eg-btn--sm pl-self" disabled={!!busy} onClick={() => flip(false)}>Switch off</button>
            : s.canSwitch ? null
              : <p className="pl-note">It can be switched on after {MIN_TEST_MONTHS} test months.</p>}</section>
      </div> : error ? null : <div className="eg-glass pl-card pl-wait" aria-busy="true">Loading…</div>}
      {open ? <HistoryUpload id={at} label={label} onClose={() => setOpen(false)} onDone={async (days) => { setOpen(false); await load(at, true); setNote(`${fmt(days)} days kept. The test below uses them.`); setTab('setup'); }} /> : null}
    </div>
  );
}

function HistoryUpload({ id, label, onClose, onDone }: { id: number; label: string; onClose: () => void; onDone: (days: number) => void }) {
  const [file, setFile] = useState<File | null>(null), [c, setC] = useState<Check | null>(null), [err, setErr] = useState(''), [busy, setBusy] = useState(''), turn = useRef(0), once = useOnce();
  const pick = async (f: File | null) => {
    const me = ++turn.current; setFile(f); setC(null); setErr(''); if (!f) { setBusy(''); return; }
    setBusy('Checking…');
    try { const r = await upload<{ check: Check }>('production', { plant: String(id), file: f }); if (me === turn.current) setC(r.check); } catch (e) { if (me === turn.current) setErr((e as Error).message); }
    if (me === turn.current) setBusy('');
  };
  const keep = () => once(async () => { setBusy('Saving and testing…'); setErr(''); try { onDone((await upload<{ check: Check }>('production', { plant: String(id), file: file!, apply: '1' })).check.days); } catch (e) { setErr(`Not saved: ${(e as Error).message}`); setBusy(''); } });
  return (
    <Dialog title={`Production history for ${label}`} onClose={onClose}>
      <p className="pl-note">The filled template, or any Excel or CSV with a date, a SKU code and a quantity on each line. Nothing is kept until you confirm.</p>
      <FilePick onFile={pick} disabled={busy === 'Saving and testing…'} />
      <div role="status" className="pl-result">{busy ? <p>{busy}</p> : null}{err ? <p className="pl-bad">{err}</p> : null}
        {c ? <>{c.days ? <p><b>{fmt(c.days)} days, {fmt(c.tonnes)} t, {fmt(c.skus)} SKUs</b>{c.from ? `, ${full(c.from)} to ${full(c.to!)}` : ''}.{c.replaces ? ` It replaces ${fmt(c.replaces)} days already here.` : ''}{c.shutdowns.length ? ` ${c.shutdowns.length} shutdown days.` : ''}</p> : null}
          {c.errorCount ? <><h3 className="pl-h3">Fix in the file first</h3><Lines items={c.errors} bad />{c.errorCount > c.errors.length ? <p className="pl-note">And {c.errorCount - c.errors.length} more.</p> : null}</> : null}
          {c.warnings.length ? <><h3 className="pl-h3">Please check</h3><Lines items={c.warnings} /></> : null}
          {c.answers.length ? <><h3 className="pl-h3">Their answers</h3><Lines items={c.answers.map((a) => `${a.question} ${a.answer || 'No answer'}`)} /></> : null}</> : null}</div>
      <div className="pl-row"><button type="button" className="eg-btn eg-btn--sm pl-end" onClick={onClose}>Cancel</button><button type="button" className="eg-btn eg-btn--sm eg-btn--primary" disabled={!c || c.errorCount > 0 || !!busy} onClick={keep}>Keep this history</button></div>
    </Dialog>
  );
}
