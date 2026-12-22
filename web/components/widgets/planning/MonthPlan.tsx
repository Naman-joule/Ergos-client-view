'use client';

import { setPlantTags } from './plant-tags';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PlanDoc, PlanView, PlantStatus } from '@/lib/planning-service';
import type { StrategyNote } from '@/lib/planning/strategy-note';
import { unpackPlan, type PackedPlan } from '@/lib/planning/pack';
import { BLOCK_KWH_PER_MW, MW_TICK, type LimitEntry, type PlanBucket, type PlanInputs, type PlanResult } from '@/lib/planning/types';
import { ApiError, Ask, cap1, dLong, fmt, get, Lines, mLong, mShort, rs, saveFile, Seg, send, useOnce, when } from './parts';
import { Daily, DayView, type DailyView } from './PlanCharts';
import { PlanSetup, spanOf, type Change } from './PlanSetup';
import { SkuFileDialog } from './SkuFile';

type Tab = 'setup' | 'bids' | 'day' | 'note' | 'checks';
const TABS = [['setup', 'Setup'], ['bids', 'Bids'], ['day', 'Day view'], ['note', 'Strategy note'], ['checks', 'Checks and history']] as const;
/** The plan being edited. Kept outside the page's state so a save under way never lands on another plan. */
interface Work { plant: number; month: string; version: number; inputs: PlanInputs; dirty: boolean; stale: boolean; running: Promise<void> | null; timer: ReturnType<typeof setTimeout> | null }
interface AskState { kind: 'lock' | 'unlock' | 'revise' | 'cancel'; upload?: boolean }

const clock = () => new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false });
const FLAG: Record<string, [string, 'negative' | 'warning' | 'accent']> = {
  CHECK_FAILED: ['Check failed', 'negative'], NO_NOC: ['No NOC', 'negative'], LIMITS_CHANGED_SINCE_LOCK: ['Limits changed', 'negative'], SEASON: ['Season', 'accent'], NOC_ENDS: ['NOC ends', 'warning'], CONTRACT_DEMAND_UNCONFIRMED: ['Contract demand', 'warning'],
  NO_PRICE_FORECAST: ['No price forecast', 'warning'], EARLIER_BIDS_OVER_CAP: ['Already over', 'warning'], NEXT_MONTH_CHANGED_SINCE_LOCK: ['Next month changed', 'warning'],
};

export function MonthPlan({ plants: first, months, plant: p0, month: m0 }: { plants: PlantStatus[]; months: string[]; plant: number; month: string }) {
  const [at, setAt] = useState({ plant: p0, month: m0 }), [plants, setPlants] = useState(first), [doc, setDoc] = useState<PlanDoc | null>(null), [plan, setPlan] = useState<PlanResult | null>(null), [inputs, setInputs] = useState<PlanInputs | null>(null);
  const [tab, setTabState] = useState<Tab>('bids'), [view, setView] = useState<DailyView>('bid'), [day, setDay] = useState(''), [status, setStatus] = useState(''), [error, setError] = useState(''), [stale, setStale] = useState(false), [ask, setAsk] = useState<AskState | null>(null), [busy, setBusy] = useState(''), [upload, setUpload] = useState(false);
  const work = useRef<Work | null>(null), turn = useRef(0), once = useOnce();

  const setTab = useCallback((t: Tab) => { setTabState(t); history.replaceState(null, '', `${location.pathname}${location.search}#${t}`); }, []);
  const sidebar = useCallback((month: string) => get<{ plants: PlantStatus[] }>(`plan?month=${month}`).then((r) => setPlants(r.plants)).catch(() => {}), []);

  /** Opens a plan. `keep` leaves what is on screen until the new figures arrive. */
  const open = useCallback(async (plant: number, month: string, keep = false) => {
    const me = ++turn.current;
    setAt({ plant, month }); setError(''); setAsk(null); setStale(false); setUpload(false); setStatus('Loading…');
    if (!keep) { setDoc(null); setPlan(null); setInputs(null); }
    const u = new URLSearchParams(location.search); u.delete('factory'); u.set('plant', String(plant)); u.set('month', month);
    history.replaceState(null, '', `${location.pathname}?${u}${location.hash}`);
    try {
      const v = await get<PlanView>(`plan?plant=${plant}&month=${month}`);
      if (me !== turn.current) return false;
      work.current = { plant, month, version: v.doc.version, inputs: v.doc.inputs, dirty: false, stale: false, running: null, timer: null };
      setDoc(v.doc); setInputs(v.doc.inputs); setPlan(unpackPlan(v.plan)); setDay((d) => (v.doc.days.includes(d) ? d : v.doc.days[0]!)); setStatus(''); setBusy('');
      void sidebar(month);
      return true;
    } catch (e) { if (me === turn.current) { work.current = null; setError((e as Error).message); setStatus(''); setBusy(''); } return false; }
  }, [sidebar]);

  useEffect(() => {
    const hash = () => { const h = location.hash.slice(1); if (TABS.some(([k]) => k === h)) setTabState(h as Tab); };
    hash(); addEventListener('hashchange', hash);
    void open(p0, m0);
    const leave = (e: BeforeUnloadEvent) => { const w = work.current; if (w && (w.dirty || w.running)) e.preventDefault(); };
    addEventListener('beforeunload', leave);
    return () => { removeEventListener('hashchange', hash); removeEventListener('beforeunload', leave); turn.current++; const w = work.current; if (w?.timer) { clearTimeout(w.timer); void save(w); } };
    // the first plan only: later ones are opened by the controls
  }, []);      // eslint-disable-line react-hooks/exhaustive-deps

  // each factory's state this month, shown in the plant dropdown
  useEffect(() => { setPlantTags(Object.fromEntries(plants.map((p) => [p.id, p.status === 'locked' ? { text: 'Locked', tone: 'ok' } : p.noc == null ? { text: 'Needs NOC', tone: 'warn' } : { text: p.status === 'draft' ? 'Draft' : 'Not started' }]))); }, [plants]);
  useEffect(() => () => setPlantTags({}), []);

  /** Saves what is typed, one request at a time; what is typed meanwhile goes in the next one. True when all is saved. */
  const save = async (w: Work): Promise<boolean> => {
    if (w.timer) { clearTimeout(w.timer); w.timer = null; }
    if (w.running) { await w.running; return !w.dirty || (!w.stale && save(w)); }
    const here = () => work.current === w;
    let ok = true;
    w.running = (async () => {
      while (w.dirty && !w.stale) {
        w.dirty = false;
        if (here()) setStatus('Recalculating…');
        try {
          const r = await send<{ version: number; plan: PackedPlan }>('plan', { action: 'save', plant: w.plant, month: w.month, version: w.version, inputs: w.inputs });
          w.version = r.version;
          if (here() && !w.dirty) { setPlan(unpackPlan(r.plan)); setError(''); setStatus(`Saved ${clock()}`); }
        } catch (e) {
          ok = false; w.dirty = true;
          if (e instanceof ApiError && e.status === 409) w.stale = true;
          if (here()) { setError(`Not saved: ${(e as Error).message}`); setStale(w.stale); setStatus(''); }
          break;
        }
      }
    })();
    await w.running; w.running = null;
    return ok;
  };
  const change: Change = (part) => {
    const w = work.current; if (!w || doc?.status !== 'draft') return;
    w.inputs = { ...w.inputs, ...(typeof part === 'function' ? part(w.inputs) : part) }; w.dirty = true; setInputs(w.inputs);
    if (w.stale) return;
    if (w.timer) clearTimeout(w.timer);
    setStatus('Recalculating…'); w.timer = setTimeout(() => { w.timer = null; void save(w); }, 450);
  };
  /** What was typed is saved to its own plan before another is opened. */
  const go = async (plant: number, month: string) => {
    const w = work.current;
    if (w?.dirty || w?.running) { if (!(await save(w)) && !confirm('Your last change could not be saved. Leave it and open the other plan?')) return; }
    await open(plant, month);
  };

  const act = (action: 'lock' | 'unlock' | 'revise' | 'cancel', extra: Record<string, unknown>, then?: () => void) => once(async () => {
    const w = work.current; if (!w) return;
    setBusy(action); setError('');
    if (action === 'cancel') { if (w.timer) clearTimeout(w.timer); if (w.running) await w.running; w.dirty = false; } else if ((w.dirty || w.running) && !(await save(w))) { setBusy(''); setAsk(null); return; }
    try { await send('plan', { action, plant: w.plant, month: w.month, version: w.version, inputs: w.inputs, ...extra }); } catch (e) {
      if (work.current === w) { setError(`${{ lock: 'Not locked', unlock: 'Not unlocked', revise: 'Not started', cancel: 'Not dropped' }[action]}: ${(e as Error).message}`); setStale(e instanceof ApiError && e.status === 409); setBusy(''); setAsk(null); }
      return;
    }
    w.dirty = false;
    if (work.current === w && (await open(w.plant, w.month, true))) then?.();
  });
  const limits = async (l: LimitEntry): Promise<string | null> => {
    const w = work.current; if (!w) return 'the plan is not open';
    if ((w.dirty || w.running) && !(await save(w))) return 'save the plan first';
    try { await send('limits', { plant: w.plant, limits: l }); } catch (e) { return (e as Error).message; }
    if (work.current === w && (await open(w.plant, w.month, true))) setStatus('Limits saved');
    return null;
  };
  const download = (format: 'csv' | 'xlsx') => once(async () => {
    const w = work.current; if (!w) return;
    if (doc!.limit.noc_mw == null) { setTab('setup'); setError('Enter the NOC and save it, then download.'); return; }
    setBusy(format); setError(''); setStatus(format === 'xlsx' ? 'Building the workbook…' : 'Building the bid sheets…');
    try { await saveFile('bids', { plant: w.plant, month: w.month, format }); setStatus(`Downloaded${spanOf(doc!) && format === 'csv' ? `, ${spanOf(doc!)} only` : ''}. A copy is kept with the plan.`); } catch (e) { setError(`Download failed: ${(e as Error).message}`); setStatus(''); }
    setBusy('');
  });
  const askUpload = () => { if (doc?.status === 'locked') setAsk({ kind: 'revise', upload: true }); else void (async () => { const w = work.current; if (w && (!(w.dirty || w.running) || (await save(w)))) setUpload(true); })(); };

  const i = months.indexOf(at.month), locked = doc?.status === 'locked', bad = plan?.checks.filter((c) => !c.ok).length ?? 0;
  return (
    <div className="pl-page">

      <div className="pl-row pl-wrap pl-head">
        <div className="pl-month"><button type="button" aria-label="Previous month" disabled={i <= 0} onClick={() => go(at.plant, months[i - 1]!)}>‹</button>
          <select aria-label="Month" value={at.month} onChange={(e) => go(at.plant, e.target.value)}>{months.map((m) => <option key={m} value={m}>{mLong(m)}</option>)}</select>
          <button type="button" aria-label="Next month" disabled={i >= months.length - 1} onClick={() => go(at.plant, months[i + 1]!)}>›</button></div>
        {doc ? <span className={`eg-chip eg-chip--${locked ? 'accent' : 'warning'}`} title={doc.lock ? `Plan code ${doc.lock.hash}` : undefined}>{doc.lock ? `Locked by ${doc.lock.by}, ${when(doc.lock.at)}` : doc.revision ? 'Draft revision' : 'Draft'}</span> : null}
        <span className="pl-note" role="status">{status}</span>
        {doc && plan ? <span className="pl-row pl-wrap pl-end">
          {doc.skus ? <button type="button" className="eg-btn eg-btn--sm" disabled={!!busy} onClick={askUpload}>Upload production plan</button> : null}
          {locked ? <><button type="button" className="eg-btn eg-btn--sm" disabled={!!busy} onClick={() => setAsk({ kind: 'unlock' })}>Unlock</button><button type="button" className="eg-btn eg-btn--sm" disabled={!!busy} onClick={() => setAsk({ kind: 'revise' })}>Revise from a date</button><button type="button" className="eg-btn eg-btn--sm" disabled={!!busy} onClick={() => download('xlsx')}>Excel summary</button><button type="button" className="eg-btn eg-btn--sm eg-btn--primary" disabled={!!busy} onClick={() => download('csv')}>Download bid sheets</button></>
            : <>{doc.revision?.canCancel ? <button type="button" className="eg-btn eg-btn--sm" disabled={!!busy} onClick={() => setAsk({ kind: 'cancel' })}>Cancel revision</button> : null}<button type="button" className="eg-btn eg-btn--sm eg-btn--primary" disabled={!!busy || stale} onClick={() => setAsk({ kind: 'lock' })}>Lock plan</button></>}
        </span> : null}
      </div>
      {error ? <div className="ecv-notice ecv-notice--negative pl-row pl-wrap" role="alert"><span className="pl-grow">{error}</span>{stale || !doc ? <button type="button" className="eg-btn eg-btn--sm" onClick={() => open(at.plant, at.month)}>{stale ? 'Reload the plan' : 'Try again'}</button> : null}</div> : null}
      {ask && doc ? <PlanAsk key={ask.kind} ask={ask} doc={doc} busy={!!busy} onNo={() => setAsk(null)} act={act} after={(k) => { if (k !== 'lock' && k !== 'cancel') setTab('setup'); if (ask.upload) setUpload(true); }} /> : null}

      {doc && plan && inputs ? <>
        <Tiles doc={doc} r={plan} />
        {doc.revision ? <p className="pl-warn">{doc.revision.start ? <><b>Revised from {dLong(doc.revision.from)}.</b> Earlier days keep their bids, {fmt(plan.totals.keptBidMwh, 1)} MWh. {locked ? 'The download has only' : 'Changes here apply to'} {spanOf(doc)}. The time-of-day limits assume every earlier bid cleared.</> : <><b>Revised from the start of the month.</b> Every day is planned again and no earlier bid is kept. {locked ? 'These bid sheets replace the ones you had.' : 'Lock it to get new bid sheets for the whole month.'}</>}{doc.revision.reason ? ` Reason: ${doc.revision.reason}` : ''}</p> : null}
        {plan.flags.length ? <ul className="pl-flags">{plan.flags.map((f, k) => <li key={k}><span className={`eg-chip eg-chip--${FLAG[f.flag]?.[1] ?? 'warning'}`}>{FLAG[f.flag]?.[0] ?? f.flag}</span><span>{cap1(f.detail)}</span></li>)}</ul> : null}
        <div className="pl-split"><Seg label="Plan sections" value={tab} options={TABS} onPick={setTab} /><button type="button" className={`pl-link${bad ? ' pl-bad' : ''}`} onClick={() => setTab('checks')}>{bad ? `${bad} of ${plan.checks.length} checks failed` : `All ${plan.checks.length} checks passed`}</button></div>
        {tab === 'setup' ? <PlanSetup key={`${doc.id}-${doc.month}-${doc.status}`} doc={doc} plan={plan} inputs={inputs} change={change} onUpload={askUpload} onLimits={limits} say={setError} /> : null}
        {tab === 'bids' ? <><Buckets r={plan} /><Daily r={plan} view={view} onView={setView} day={day} onDay={setDay} onOpen={() => setTab('day')} from={doc.revision?.start ?? null} /></> : null}
        {tab === 'day' ? <DayView r={plan} day={day} onDay={setDay} /> : null}
        {tab === 'note' ? <NoteCard key={`${doc.id}-${doc.month}-${doc.lock?.hash}`} doc={doc} onSaved={(note) => { setDoc((d) => (d && { ...d, note })); void open(at.plant, at.month, true); }} /> : null}
        {tab === 'checks' ? <Checks doc={doc} r={plan} /> : null}
        {upload ? <SkuFileDialog plant={doc.id} label={doc.label} month={doc.month} span={spanOf(doc)} version={work.current?.version ?? doc.version} inputs={inputs} onClose={() => setUpload(false)} onUsed={async () => { setUpload(false); if (await open(doc.id, doc.month, true)) { setView('blocks'); setTab('bids'); setStatus('Production plan in use. Check the bids, then lock the plan.'); } }} /> : null}
      </> : error ? null : <div className="eg-glass pl-card pl-wait" aria-busy="true">Working out the plan…</div>}
    </div>
  );
}

function PlanAsk({ ask, doc, busy, onNo, act, after }: { ask: AskState; doc: PlanDoc; busy: boolean; onNo: () => void; act: (a: AskState['kind'], extra: Record<string, unknown>, then?: () => void) => void; after: (k: AskState['kind']) => void }) {
  const [reason, setReason] = useState(ask.upload ? 'Plant changed its SKU plan' : ''), k = ask.kind;
  // the day-ahead session for tomorrow opens at 10:00 IST
  const [days, best] = useMemo(() => {
    const now = new Date(Date.now() + 5.5 * 36e5), plus = (n: number) => new Date(now.getTime() + n * 864e5).toISOString().slice(0, 10), ds = doc.days.filter((d) => d >= plus(1)), b = plus(now.getUTCHours() < 10 ? 1 : 2);
    return [ds, ds.find((d) => d >= b) ?? ds[0] ?? ''];
  }, [doc]);
  const [from, setFrom] = useState(best), why = <label className="pl-row pl-grow">Why?<span className="eg-input pl-grow"><input required maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={k === 'revise' ? 'Plant changed its SKU plan' : ''} autoFocus /></span></label>;
  if (k === 'lock') return <Ask verb="Lock plan" busy={busy} onNo={onNo} onYes={() => act('lock', {}, () => after(k))}><span className="pl-grow">{spanOf(doc) ? `Lock the revision for ${doc.label}? New bid sheets cover ${spanOf(doc)}; they replace the ones you have for those days.` : `Lock ${doc.label} for ${mLong(doc.month)}? Level, days and buffers freeze, and the bid sheets come from this plan${doc.revision ? ' and replace the ones you had' : ''}.`}</span></Ask>;
  if (k === 'cancel') return <Ask verb="Drop revision" busy={busy} onNo={onNo} onYes={() => act('cancel', {}, () => after(k))}><span className="pl-grow">Drop this revision and go back to the locked plan?</span></Ask>;
  if (k === 'unlock') return <Ask verb="Unlock plan" busy={busy} onNo={onNo} onYes={() => act('unlock', { reason }, () => after(k))}>{why}</Ask>;
  if (!days.length) return <div className="pl-ask"><span className="pl-grow">There are no days left in this month to revise.</span><button type="button" className="eg-btn eg-btn--sm" onClick={onNo}>Close</button></div>;
  return <Ask verb="Start revision" busy={busy} onNo={onNo} onYes={() => act('revise', { from, reason }, () => after(k))}>{ask.upload ? <span className="pl-full">This plan is locked. Choose the day the new production plan starts, then upload it.</span> : null}<label className="pl-row">New plan from<span className="eg-input pl-sel"><select value={from} onChange={(e) => setFrom(e.target.value)}>{days.map((d) => <option key={d} value={d}>{dLong(d)}</option>)}</select></span></label>{why}</Ask>;
}

const capBy = (r: PlanResult) => (r.limits.noc_mw != null && r.limits.noc_mw <= (r.limits.cd_mw ?? Infinity) ? 'NOC' : 'Contract demand');
/** Figures in a row of tiles; a tile marked `text` holds words, which may wrap. */
export function Kpis({ items }: { items: ([string, string, string, string] | [string, string, string, string, 'text'])[] }) {
  return <section className="eg-glass pl-kpis" aria-label="Totals">{items.map(([l, v, u, n, k]) => <div key={l}><span>{l}</span><b className={k ? 'is-text' : undefined}>{v}{u ? <i>{u}</i> : null}</b><span>{n}</span></div>)}</section>;
}
function Tiles({ doc, r }: { doc: PlanDoc; r: PlanResult }) {
  const t = r.totals;
  return <Kpis items={[
    ['Expected savings', rs(t.savingsP50), '', `in the ${mLong(t.settleMonth)} bill. ${rs(t.savingsP90)} if prices run high, ${rs(t.savingsP10)} if low`],
    ['Consumption', fmt(t.loadMwh), 'MWh', `${fmt(t.loadMwh / doc.days.length, 1)} MWh a day, ${t.workDays} working days`],
    ['IEX to buy', fmt(t.bidMwh, 1), 'MWh', `${fmt(t.deliveredMwh, 1)} reaches the meter`],
    ['Grid replaced', fmt(t.replacedPct * 100, 1), '%', `of the ${mShort(t.settleMonth)} bill; ${fmt(t.gridMwh)} MWh still from grid`],
    ['Most per block', fmt(r.limits.block_cap_mw, 2), 'MW', `set by the ${capBy(r).replace(/^C/, 'c')}`],
  ]} />;
}

/** What stops a bucket from taking more IEX: the same tests the optimiser applies. */
function heldBy(r: PlanResult, b: PlanBucket): string {
  if (b.keptKwh > b.capKwh) return 'Earlier bids fill it';
  if (b.capKwh <= 0) return 'OA solar covers it';
  if (b.headroomKwh < MW_TICK * BLOCK_KWH_PER_MW * r.landed.lossFactor + 1) return `${fmt((1 - r.settings.quantity_buffer) * 100)}% cap reached`;
  const x = r.blocks.filter((q) => q.bucket === b.bucket && q.kind === 'work' && !q.kept);
  if (!x.some((q) => q.p50 != null)) return x.length ? 'No price forecast' : 'No working days';
  const c = x.filter((q) => q.p50 != null && q.maxPrice > 0 && q.p50 * 1000 <= q.maxPrice);
  if (!c.length) return 'Price';
  const top = Math.floor(r.limits.block_cap_mw * 10 + 1e-6) / 10;
  if (top < MW_TICK) return capBy(r);
  return c.filter((q) => q.mw >= top - 1e-6).length >= c.length * 0.95 ? `${capBy(r)} and price` : r.days.some((d) => d.gated) ? 'Least savings a day' : 'Price';
}
function Buckets({ r }: { r: PlanResult }) {
  const k = (v: number) => fmt(v / 1000, 1), sum = (f: 'loadKwh' | 'settleKwh' | 'solarKwh' | 'capKwh' | 'plannedKwh' | 'headroomKwh') => r.buckets.reduce((a, b) => a + b[f], 0), all = { loadKwh: sum('loadKwh'), settleKwh: sum('settleKwh'), solarKwh: sum('solarKwh'), capKwh: sum('capKwh'), plannedKwh: sum('plannedKwh'), headroomKwh: sum('headroomKwh') };
  const cells = (b: typeof all, rep: number, why: string) => { const w = b.capKwh > 0 ? Math.min(100, (b.plannedKwh / b.capKwh) * 100) : 0; return <><td className="num">{k(b.loadKwh)}</td><td className="num">{k(b.settleKwh)}</td><td className="num">{b.solarKwh > 0 ? k(b.solarKwh) : '–'}</td><td className="num">{k(b.capKwh)}</td><td><div className="pl-meter" title={`${fmt(w, 1)}% of the cap`}><b>{k(b.plannedKwh)}</b><span><i style={{ width: `${w}%` }} /></span></div></td><td className="num">{b.headroomKwh < -1 ? <span className="eg-chip eg-chip--negative">Over</span> : null} {k(b.headroomKwh)}</td><td className="num">{fmt(rep * 100, 1)}%</td><td className="nowrap">{why}</td></>; };
  return (
    <section className="eg-glass pl-card">
      <div className="pl-split"><h2 className="pl-h2">IEX by time-of-day bucket</h2><span className="pl-note">MWh. Bought in {mShort(r.month)}, settled by bucket in the {mShort(r.settlement.month)} bill. Cap = {fmt((1 - r.settings.quantity_buffer) * 100)}% of the lower month, less OA solar.</span></div>
      <div className="ecv-table-wrap"><table className="ecv-table pl-table" style={{ minWidth: 900 }}><thead><tr><th>Bucket</th><th className="num">{mShort(r.month)} use</th><th className="num">{mShort(r.settlement.month)} use</th><th className="num">OA solar</th><th className="num">Cap</th><th className="pl-plannedh">IEX planned</th><th className="num">Room left</th><th className="num">Grid replaced</th><th>Held back by</th></tr></thead>
        <tbody>{r.buckets.map((b) => { const m = /^(.*?) (\d\d) to (\d\d)$/.exec(b.bucket); return <tr key={b.bucket}><td className="nowrap">{m ? <><b>{m[1]}</b> <span className="pl-note">{m[2]}:00 to {m[3]}:00</span></> : b.bucket}</td>{cells(b, b.replacedPct ?? 0, heldBy(r, b))}</tr>; })}</tbody>
        <tfoot><tr><td>Month</td>{cells(all, all.settleKwh ? all.plannedKwh / all.settleKwh : 0, '')}</tr></tfoot></table></div>
    </section>
  );
}

/** Claude's note on a locked plan: headings, bullets and short paragraphs, as plain text. */
function NoteText({ text }: { text: string }) {
  const lines = text.replace(/\*\*/g, '').split('\n').map((l) => l.trim()).filter(Boolean), out: React.ReactNode[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!, head = /^#*\s*([A-Z][A-Za-z ]+):\s*(.*)$/.exec(l);
    if (/^[-•*]\s/.test(l)) {
      const items: string[] = [];
      while (i < lines.length && /^[-•*]\s/.test(lines[i]!)) items.push(lines[i++]!.replace(/^[-•*]\s+/, ''));
      i--; out.push(<ul key={i} className="pl-note-list">{items.map((x, k) => <li key={k}>{x}</li>)}</ul>);
    } else if (head && head[1]!.split(' ').length <= 4) out.push(<p key={i} className="pl-body"><b>{head[1]}:</b>{head[2] ? ` ${head[2]}` : ''}</p>);
    else out.push(<p key={i} className="pl-body">{l.replace(/^#+\s*/, '')}</p>);
  }
  return <div className="pl-note-text">{out}</div>;
}

function NoteCard({ doc, onSaved }: { doc: PlanDoc; onSaved: (n: StrategyNote) => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), n = doc.note;
  const write = async () => {
    setBusy(true); setError('');
    try { const r = await send<{ note: StrategyNote }>('note', { plant: doc.id, month: doc.month }); onSaved(r.note); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <section className="eg-glass pl-card">
      <div className="pl-row pl-wrap"><h2 className="pl-h2 pl-grow">Strategy note</h2>
        {doc.lock && doc.noteReady ? <button type="button" className={`eg-btn eg-btn--sm${n ? '' : ' eg-btn--primary'}`} disabled={busy} onClick={write}>{busy ? 'Writing…' : n ? 'Write again' : 'Write note'}</button> : null}</div>
      {!doc.lock ? <p className="pl-note">Lock the plan first. The note explains a locked plan to the people who read its bid sheets.</p>
        : !doc.noteReady && !n ? <p className="pl-note">Notes can’t be written here yet: the server has no ANTHROPIC_API_KEY.</p> : null}
      {busy ? <p className="pl-note" aria-live="polite">Claude is writing the note from this plan’s figures. This takes about 20 seconds.</p> : null}
      {error ? <div className="ecv-notice ecv-notice--negative" role="alert">{error}</div> : null}
      {n ? <>
        <NoteText text={n.text} />
        <p className="pl-note">Written by Claude ({n.model}) for plan {n.hash}, {when(n.at)}, at {n.by}’s request. It explains the bids and uses only this plan’s figures; the bids come from the optimiser. It goes in the Excel summary.</p>
      </> : doc.lock && doc.noteReady && !busy ? <p className="pl-note">No note for this lock yet. Claude reads the plan’s totals, ToD buckets, limits, largest bid days and flags, and writes a short note for the energy manager and management. Unlocking the plan discards it.</p> : null}
    </section>
  );
}

function Checks({ doc, r }: { doc: PlanDoc; r: PlanResult }) {
  return (
    <div className="pl-cols">
      <section className="eg-glass pl-card"><h2 className="pl-h2">Checks</h2><ul className="pl-checks">{r.checks.map((c) => <li key={c.check}><span className={`eg-chip eg-chip--${c.ok ? 'accent' : 'negative'}`}>{c.ok ? 'Passed' : `${fmt(c.failures)} failed`}</span><span><b>{cap1(c.check)}</b><small>{c.detail}</small></span></li>)}</ul></section>
      <section className="eg-glass pl-card"><h2 className="pl-h2">History</h2>{doc.log.length ? <ul className="pl-checks">{doc.log.map((l, i) => <li key={i}><span><b>{l.action}</b><small>{l.by}, {l.at}{l.reason ? `. ${l.reason}` : ''}</small></span></li>)}</ul> : <p className="pl-note">Nothing yet.</p>}</section>
      <section className="eg-glass pl-card"><h2 className="pl-h2">How the numbers are made</h2><p className="pl-note">Meter data to {dLong(doc.through)}. {r.priceSource}</p><Lines items={r.notes.map((n) => `${cap1(n.key.replaceAll('_', ' '))}: ${n.value}. ${n.source}${n.effect ? `. ${n.effect}` : ''}`)} /></section>
    </div>
  );
}
