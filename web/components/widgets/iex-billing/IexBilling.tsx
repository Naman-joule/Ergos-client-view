'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { addDays, monthDays } from '@/lib/iex-billing/calc';
import { inr, type Paise } from '@/lib/iex-billing/money';

// IEX billing: one page. The plant's traded days month by month and its wallet; a statement of days already traded (a
// Word statement and one PDF of IEX's day reports); and the email that sends them, with the payment position and any
// funding asked for days to come. Aayuda Energy Ventures LLP is the issuer of all of it.

interface Day { date: string; market: string; mwh: number; amount: Paise; statementId: number | null }
interface Statement {
  id: number; from: string; to: string; days: number; kwh: number; amount: Paise; pages: number; createdBy: string | null; createdAt: string;
  cancelled: null | { at: string; by: string | null; reason: string }; paid: Paise; emails: number; lastEmail: null | { at: string; to: string[] };
}
interface Email {
  id: number; statementId: number | null; period: string | null; to: string[]; cc: string[]; subject: string; createdBy: string | null;
  createdAt: string; sentAt: string | null; error: string | null;
}
type WalletKind = 'OPENING' | 'RECEIPT' | 'ADJUSTMENT';
interface WalletEntry {
  id: number; kind: WalletKind; date: string; amount: Paise; reference: string | null; note: string | null; statement: { id: number; period: string } | null;
  createdBy: string | null; createdAt: string; voided: null | { at: string; by: string | null; reason: string };
}
interface Wallet {
  start: string | null; opening: Paise; received: Paise; adjusted: Paise; consumed: Paise; consumedDays: number; lastDay: string | null;
  balance: Paise | null; perDay: Paise | null; daysLeft: number | null; months: { month: string; consumed: Paise; received: Paise }[]; entries: WalletEntry[];
}
interface Suggestion { perDay: Paise; dates: number; from: string; to: string; days: number; amount: Paise; basis: string }
interface Page {
  plants: { id: number; name: string; client: string; site: string; portfolio: string | null }[]; plant: number | null; month: string; today: string; latest: string | null;
  days: Day[]; statements: Statement[]; emails: Email[]; wallet: Wallet; lastRecipients: null | { to: string[]; cc: string[]; greeting: string };
  advance: { from: string; to: string; suggestion: Suggestion | null }; canMake: boolean;
  ready: { iex: boolean; dayReports: boolean; files: boolean; mail: 'smtp' | 'test folder' | null; from: string | null; logo: boolean };
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const dShort = (iso: string) => `${Number(iso.slice(8))} ${MON[Number(iso.slice(5, 7)) - 1]}`;
const dLong = (iso: string) => `${dShort(iso)} ${iso.slice(0, 4)}`;
const monthLabel = (m: string) => `${MONTHS[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}`;
const shift = (m: string, n: number) => { const d = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5)) - 1 + n, 1)); return d.toISOString().slice(0, 7); };
const mwh = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 3 });
const kwh = (v: number) => Math.round(v).toLocaleString('en-IN');
/** ₹12.3L / ₹45.6K, for the calendar */
const short = (p: Paise) => { const r = p / 100, a = Math.abs(r); return `${r < 0 ? '−' : ''}₹${a >= 1e5 ? `${(a / 1e5).toFixed(1)}L` : a >= 1e3 ? `${(a / 1e3).toFixed(1)}K` : a.toFixed(0)}`; };
const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { cache: 'no-store', ...init });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.error ?? `The server answered ${res.status}.`);
  return body as T;
}
const post = <T,>(body: unknown) => api<T>('/api/iex-billing', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const fileUrl = (id: number, kind: 'docx' | 'pdf') => `/api/iex-billing/file?id=${id}&kind=${kind}`;

export function IexBilling() {
  const [plant, setPlant] = useState<number | null>(null);
  const [month, setMonth] = useState<string | null>(null);
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [mailFor, setMailFor] = useState<{ statementId: number | null; n: number } | null>(null);

  const load = useCallback(async (p: number | null, m: string | null) => {
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (p) qs.set('plant', String(p));
      if (m) qs.set('month', m);
      const r = await api<Page>(`/api/iex-billing?${qs}`);
      setPage(r); setPlant(r.plant); setMonth(r.month);
    } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => { void load(null, null); }, [load]);

  if (error && !page) return <div className="ib-page"><p className="ib-warn" role="alert">{error}</p></div>;
  if (!page) return <div className="ib-page"><div className="eg-glass ib-card ib-wait">Loading…</div></div>;
  if (!page.plant) return <div className="ib-page"><div className="eg-glass ib-card"><b>No plant is switched on for the billing account.</b><p className="ib-note">A65 and Campa Muzaffarnagar are switched on; you may not see them.</p></div></div>;

  const refresh = () => load(plant, month);
  const p = page.plants.find((x) => x.id === page.plant)!;
  const compose = (statementId: number | null) => { setMailFor({ statementId, n: Date.now() }); setDone(null); setTimeout(() => document.getElementById('ib-mail')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50); };
  return (
    <div className="ib-page">
      <div className="eg-glass ib-bar">
        <label className="ib-row"><span className="ib-note">Plant</span>
          <select className="eg-input ib-sel" value={page.plant} onChange={(e) => { setMailFor(null); void load(Number(e.target.value), null); }} aria-label="Plant">
            {page.plants.map((x) => <option key={x.id} value={x.id}>{x.site} · {x.client}</option>)}
          </select>
        </label>
        <div className="ib-month" role="group" aria-label="Month">
          <button type="button" onClick={() => load(plant, shift(page.month, -1))} aria-label="Previous month">‹</button>
          <b>{monthLabel(page.month)}</b>
          <button type="button" onClick={() => load(plant, shift(page.month, 1))} disabled={page.month >= page.today.slice(0, 7)} aria-label="Next month">›</button>
        </div>
        <span className="ib-note ib-end">IEX reports synced to {page.latest ? dLong(page.latest) : '—'}</span>
      </div>
      {error ? <p className="ib-warn" role="alert">{error}</p> : null}
      {done ? <p className="ib-ok" role="status">{done}</p> : null}
      {!page.ready.dayReports ? <p className="ib-warn">The IEX API login isn’t set up on this server, so statements can’t be made here yet. The days below come from the synced copy.</p> : null}
      {page.ready.dayReports && !page.ready.iex ? <p className="ib-warn">Test copy: day reports are printed from the synced copy, not fetched from IEX, and every statement is marked TEST.</p> : null}

      <WalletCard key={`w${page.plant}`} page={page} onChange={(msg) => { setDone(msg); void refresh(); }} />
      <MonthView page={page} />

      <div className="ib-cols">
        <MakeStatement key={`t${page.plant}${page.month}${page.statements.length}`} page={page}
          onDone={(id, n) => { setDone(`The statement is made (${n} reports). Check its Word file and PDF, then email it.`); void refresh(); compose(id); }} />
        <Logo page={page} onChange={(msg) => { setDone(msg); void refresh(); }} />
      </div>

      <Statements page={page} onEmail={compose} onChange={(msg) => { setDone(msg); void refresh(); }} />
      {mailFor ? <Composer key={`${page.plant}-${mailFor.n}`} page={page} plantLabel={`${p.client} · ${p.site}`} statementId={mailFor.statementId}
        onClose={() => setMailFor(null)} onSent={(msg) => { setMailFor(null); setDone(msg); void refresh(); }} /> : null}
      <Sent page={page} />
    </div>
  );
}

const KIND_LABEL: Record<WalletKind, string> = { OPENING: 'Opening balance', RECEIPT: 'Payment received', ADJUSTMENT: 'Adjustment' };
const signed = (p: Paise) => `${p < 0 ? '−' : '+'}${inr(Math.abs(p))}`;

// The wallet: money the plant has paid in, less its IEX obligations since the wallet started. Admins record payments
// (optionally against a statement), adjustments and the opening balance; a wrong entry is voided with a reason, never edited.
function WalletCard({ page, onChange }: { page: Page; onChange: (msg: string) => void }) {
  const w = page.wallet;
  const [kind, setKind] = useState<WalletKind | null>(null);
  const [voiding, setVoiding] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const low = w.balance != null && (w.balance < 0 || (w.daysLeft != null && w.daysLeft < 7));
  const voidIt = async (e: WalletEntry) => {
    setErr(null);
    try { await post({ action: 'wallet-void', id: e.id, reason }); setVoiding(null); setReason(''); onChange(`${KIND_LABEL[e.kind]} of ${inr(Math.abs(e.amount))} is voided.`); }
    catch (x) { setErr((x as Error).message); }
  };
  return (
    <section className="eg-glass ib-card" aria-labelledby="ib-wallet">
      <div className="ib-row ib-wrap ib-between">
        <h2 className="ib-h2" id="ib-wallet">Wallet</h2>
        {page.canMake ? (
          <div className="ib-row ib-wrap">
            <button type="button" className="eg-btn eg-btn--sm eg-btn--primary" onClick={() => { setKind('RECEIPT'); setErr(null); }}>Record payment</button>
            <button type="button" className="eg-btn eg-btn--sm eg-btn--ghost" onClick={() => { setKind('ADJUSTMENT'); setErr(null); }}>Adjust</button>
            <button type="button" className="eg-btn eg-btn--sm eg-btn--ghost" onClick={() => { setKind('OPENING'); setErr(null); }}>{w.opening || w.entries.some((e) => e.kind === 'OPENING' && !e.voided) ? 'Opening balance' : 'Set opening balance'}</button>
          </div>
        ) : null}
      </div>
      {w.balance == null ? (
        <p className="ib-note">No wallet yet. {page.canMake ? 'Set the opening balance (what the plant had with you on a date), or record its first payment, or make the first statement; the IEX obligations from that date are counted.' : 'An admin starts it with an opening balance, the first payment or the first statement.'}</p>
      ) : (
        <>
          <div className="ib-wallet">
            <div className={`ib-balance ${w.balance < 0 ? 'ib-neg' : low ? 'ib-lowbal' : ''}`}>
              <span className="ib-note">Balance left</span>
              <b>{w.balance < 0 ? '−' : ''}{inr(Math.abs(w.balance))}</b>
              <span className="ib-note">
                {w.balance < 0 ? 'owed by the plant' : w.daysLeft != null ? `about ${w.daysLeft} trading ${w.daysLeft === 1 ? 'day' : 'days'} at ${inr(w.perDay!)} a day` : ''}
                {w.lastDay ? ` · IEX to ${dShort(w.lastDay)}` : ''}
              </span>
            </div>
            <dl className="ib-sum">
              <div><dt>Opening ({dShort(w.start!)})</dt><dd className="num">{inr(w.opening)}</dd></div>
              <div><dt>Received</dt><dd className="num">+{inr(w.received)}</dd></div>
              {w.adjusted ? <div><dt>Adjustments</dt><dd className="num">{signed(w.adjusted)}</dd></div> : null}
              <div><dt>IEX obligations ({w.consumedDays} days)</dt><dd className="num">−{inr(w.consumed)}</dd></div>
            </dl>
          </div>
          {low ? <p className="ib-warn">{w.balance < 0 ? 'The plant owes money: email a statement asking for it.' : 'The wallet runs out within a week: email a funding request.'}</p> : null}
        </>
      )}
      {kind ? <WalletForm key={kind} kind={kind} page={page} onCancel={() => setKind(null)} onSaved={(msg) => { setKind(null); onChange(msg); }} /> : null}
      {err ? <p className="ib-bad" role="alert">{err}</p> : null}
      {w.entries.length || w.months.length ? (
        <details className="ib-hist">
          <summary className="ib-note">History: {w.entries.length} {w.entries.length === 1 ? 'entry' : 'entries'}, month by month</summary>
          {w.months.length ? (
            <div className="ecv-table-wrap"><table className="ecv-table ib-table">
              <thead><tr><th>Month</th><th className="num">Received</th><th className="num">IEX obligations</th></tr></thead>
              <tbody>{w.months.map((m) => <tr key={m.month}><td>{monthLabel(m.month)}</td><td className="num">{m.received ? inr(m.received) : '—'}</td><td className="num">{m.consumed ? inr(m.consumed) : '—'}</td></tr>)}</tbody>
            </table></div>
          ) : null}
          <div className="ecv-table-wrap"><table className="ecv-table ib-table">
            <thead><tr><th>Date</th><th>Entry</th><th className="num">Amount</th><th /></tr></thead>
            <tbody>{w.entries.map((e) => (
              <tr key={e.id} className={e.voided ? 'ib-cancelled' : ''}>
                <td className="nowrap">{dLong(e.date)}</td>
                <td>{KIND_LABEL[e.kind]}{e.statement ? ` for the statement of ${e.statement.period}` : ''}
                  <div className="ib-note ib-why">{[e.reference, e.note].filter(Boolean).join(' · ')}{e.createdBy ? `${e.reference || e.note ? ' · ' : ''}by ${e.createdBy}` : ''}</div>
                  {e.voided ? <div className="ib-note ib-why">Voided {e.voided.at}{e.voided.by ? ` by ${e.voided.by}` : ''}: {e.voided.reason}</div> : null}</td>
                <td className="num nowrap">{e.kind === 'OPENING' ? inr(e.amount) : signed(e.amount)}</td>
                <td>
                  {page.canMake && !e.voided && voiding !== e.id ? <button type="button" className="ib-link ib-bad" onClick={() => { setVoiding(e.id); setReason(''); setErr(null); }}>Void…</button> : null}
                  {voiding === e.id ? (
                    <div className="ib-row ib-wrap ib-cancel">
                      <input className="eg-input" placeholder="Why it is voided" value={reason} maxLength={500} onChange={(x) => setReason(x.target.value)} aria-label="Why the entry is voided" autoFocus />
                      <button type="button" className="eg-btn eg-btn--sm" disabled={reason.trim().length < 3} onClick={() => voidIt(e)}>Void</button>
                      <button type="button" className="ib-link" onClick={() => setVoiding(null)}>Keep it</button>
                    </div>
                  ) : null}
                </td>
              </tr>
            ))}</tbody>
          </table></div>
        </details>
      ) : null}
    </section>
  );
}

function WalletForm({ kind, page, onCancel, onSaved }: { kind: WalletKind; page: Page; onCancel: () => void; onSaved: (msg: string) => void }) {
  const [date, setDate] = useState(page.today);
  const [amount, setAmount] = useState('');
  const [sign, setSign] = useState<1 | -1>(1);
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [statementId, setStatementId] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const open = page.statements.filter((d) => !d.cancelled && d.paid < d.amount);
  const hasOpening = page.wallet.entries.some((e) => e.kind === 'OPENING' && !e.voided);
  const save = async () => {
    setBusy(true); setErr(null);
    const a = amount.trim().replace(/^[-−]/, '');
    try {
      await post({ action: 'wallet-add', plant: page.plant, kind, date, amount: kind === 'ADJUSTMENT' && sign < 0 ? `-${a}` : kind === 'OPENING' ? amount.trim().replace('−', '-') : a, reference, note, statementId: statementId || null });
      onSaved(`${KIND_LABEL[kind]} saved.`);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="ib-form">
      <b>{KIND_LABEL[kind]}</b>
      {kind === 'OPENING' ? <p className="ib-note">{hasOpening ? 'There is an opening balance already; void it in the history first to set a new one.' : 'What the plant had with you at the start of this date (negative if it owed you). IEX obligations from this date on are taken from it.'}</p> : null}
      <div className="ib-row ib-wrap">
        <label className="ib-field"><span>Date</span><input className="eg-input" type="date" value={date} max={page.today} onChange={(e) => setDate(e.target.value)} /></label>
        {kind === 'ADJUSTMENT' ? (
          <label className="ib-field"><span>Direction</span>
            <select className="eg-input" value={sign} onChange={(e) => setSign(Number(e.target.value) as 1 | -1)}><option value={1}>Add to wallet</option><option value={-1}>Take from wallet</option></select></label>
        ) : null}
        <label className="ib-field"><span>Amount (₹)</span><input className="eg-input num" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus /></label>
        {kind === 'RECEIPT' ? <>
          <label className="ib-field"><span>UTR / reference</span><input className="eg-input" value={reference} maxLength={120} onChange={(e) => setReference(e.target.value)} /></label>
          <label className="ib-field"><span>Against statement (optional)</span>
            <select className="eg-input" value={statementId} onChange={(e) => { setStatementId(e.target.value); const d = open.find((x) => String(x.id) === e.target.value); if (d && !amount) setAmount(String((d.amount - d.paid) / 100)); }}>
              <option value="">—</option>
              {open.map((d) => <option key={d.id} value={d.id}>{dShort(d.from)} – {dLong(d.to)} · {inr(d.amount - d.paid)} due</option>)}
            </select></label>
        </> : null}
      </div>
      <label className="ib-field ib-full"><span>{kind === 'ADJUSTMENT' ? 'Why (required)' : 'Note (optional)'}</span><input className="eg-input" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} /></label>
      {err ? <p className="ib-bad" role="alert">{err}</p> : null}
      <div className="ib-row">
        <button type="button" className="eg-btn eg-btn--sm eg-btn--primary" onClick={save} disabled={busy || !amount.trim() || (kind === 'OPENING' && hasOpening) || (kind === 'ADJUSTMENT' && note.trim().length < 3)}>{busy ? 'Saving…' : 'Save'}</button>
        <button type="button" className="ib-link" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

function MonthView({ page }: { page: Page }) {
  const cal = useMemo(() => monthDays(page.month, page.days.map((d) => ({ ...d }))), [page.month, page.days]);
  const dates = new Set(page.days.map((d) => d.date));
  const total = page.days.reduce((s, d) => s + d.amount, 0), energy = page.days.reduce((s, d) => s + d.mwh, 0);
  const billed = page.days.filter((d) => d.statementId), billedAmt = billed.reduce((s, d) => s + d.amount, 0);
  const periodOf = (id: number) => { const s = page.statements.find((x) => x.id === id); return s ? `${dShort(s.from)}–${dShort(s.to)}` : `#${id}`; };
  const lead = (new Date(`${page.month}-01T00:00:00Z`).getUTCDay() + 6) % 7; // Monday first
  return (
    <section className="eg-glass ib-card" aria-label={`Traded days in ${monthLabel(page.month)}`}>
      <div className="ib-kpis">
        <div><span>Traded days</span><b>{dates.size}</b><span>{page.days.length} reports</span></div>
        <div><span>Energy traded</span><b>{mwh(energy)} MWh</b></div>
        <div><span>IEX obligation</span><b>{inr(total)}</b></div>
        <div><span>On a statement</span><b>{inr(billedAmt)}</b><span>{new Set(billed.map((d) => d.date)).size} days</span></div>
        <div><span>Not on one yet</span><b>{inr(total - billedAmt)}</b><span>{dates.size - new Set(billed.map((d) => d.date)).size} days</span></div>
      </div>
      <div className="ib-cal" role="table" aria-label="Calendar">
        <div className="ib-cal__head" role="row">{['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((w) => <span key={w} role="columnheader">{w}</span>)}</div>
        <div className="ib-cal__grid">
          {Array.from({ length: lead }, (_, i) => <span key={`x${i}`} className="ib-day ib-day--pad" aria-hidden="true" />)}
          {cal.map(({ date, markets }) => {
            const ms = markets as Day[], future = date >= page.today, unsynced = !future && (!page.latest || date > page.latest);
            const nums = [...new Set(ms.map((m) => m.statementId).filter((x): x is number => x != null))];
            const cls = ms.length ? (ms.every((m) => m.statementId) ? 'ib-day--billed' : 'ib-day--traded') : future || unsynced ? 'ib-day--later' : '';
            const title = ms.length ? ms.map((m) => `${m.market}: ${mwh(m.mwh)} MWh, ${inr(m.amount)}${m.statementId ? ` (on the statement of ${periodOf(m.statementId)})` : ' (not on a statement)'}`).join('\n') : future ? 'Not traded yet' : unsynced ? 'IEX report not synced yet' : 'No IEX trade';
            return (
              <div key={date} className={`ib-day ${cls}`} title={title} role="cell" aria-label={`${dShort(date)}: ${title.replace(/\n/g, '; ')}`}>
                <span className="ib-day__n">{Number(date.slice(8))}</span>
                {ms.map((m) => <span key={m.market} className="ib-day__m"><i>{m.market}</i>{short(m.amount)}</span>)}
                {nums.length ? <span className="ib-day__num">{nums.map(periodOf).join(', ')}</span> : null}
              </div>
            );
          })}
        </div>
      </div>
      <p className="ib-note"><span className="ib-key ib-day--traded" /> traded, not on a statement <span className="ib-key ib-day--billed" /> on a statement (its period) · Hover a day for its markets. A report with no energy and no amount isn’t counted as traded.</p>
    </section>
  );
}


function MakeStatement({ page, onDone }: { page: Page; onDone: (id: number, reports: number) => void }) {
  const yesterday = addDays(page.today, -1);
  // the month on screen: its first to its last traded day not on a statement (else the whole month, up to yesterday)
  const open = page.days.filter((d) => !d.statementId).map((d) => d.date).sort();
  const end = `${page.month}-${String(new Date(Date.UTC(Number(page.month.slice(0, 4)), Number(page.month.slice(5)), 0)).getUTCDate()).padStart(2, '0')}`;
  const [from, setFrom] = useState(open[0] ?? `${page.month}-01`);
  const [to, setTo] = useState(open[open.length - 1] ?? (end < yesterday ? end : yesterday));
  const [check, setCheck] = useState<null | { days: Day[]; stated: number; totals: { count: number; dates: number; mwh: number; amount: Paise } }>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setCheck(null); setErr(null);
    if (!from || !to || to < from) return;
    api<NonNullable<typeof check>>(`/api/iex-billing?plant=${page.plant}&from=${from}&to=${to}`).then((r) => { if (live) setCheck(r); }, (e) => { if (live) setErr((e as Error).message); });
    return () => { live = false; };
  }, [from, to, page.plant, page.statements.length]);

  const make = async () => {
    setBusy(true); setErr(null);
    try { const r = await post<{ id: number }>({ action: 'statement', plant: page.plant, from, to }); onDone(r.id, check?.days.length ?? 0); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <section className="eg-glass ib-card" aria-labelledby="ib-make">
      <h2 className="ib-h2" id="ib-make">Make a statement</h2>
      <p className="ib-note">For days already traded: a Word statement with a row per day, and one PDF of IEX’s daily obligation reports, one annexure per day, fetched from IEX now.</p>
      <div className="ib-row ib-wrap">
        <label className="ib-field"><span>From</span><input className="eg-input" type="date" value={from} max={yesterday} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="ib-field"><span>To</span><input className="eg-input" type="date" value={to} max={yesterday} onChange={(e) => setTo(e.target.value)} /></label>
      </div>
      {check ? (
        <div className="ib-sum">
          <div><span>Traded days</span><b>{check.totals.dates}</b><span>{check.totals.count} reports{check.stated ? ` · ${check.stated} on a statement already, left out` : ''}</span></div>
          <div><span>Energy</span><b>{kwh(check.totals.mwh * 1000)} kWh</b></div>
          <div><span>Total</span><b>{inr(check.totals.amount, { decimals: true })}</b></div>
        </div>
      ) : <p className="ib-note">{to < from ? 'The to date is before the from date.' : err ? '' : 'Checking…'}</p>}
      {check && check.days.length ? (
        <details>
          <summary className="ib-note">The days</summary>
          <div className="ecv-table-wrap ib-scroll"><table className="ecv-table ib-table"><thead><tr><th>Annexure</th><th>Date</th><th>Market</th><th className="num">kWh</th><th className="num">IEX total</th></tr></thead>
            <tbody>{check.days.map((d, i) => <tr key={d.date + d.market}><td>{i + 1}</td><td>{dLong(d.date)}</td><td>{d.market}</td><td className="num">{kwh(d.mwh * 1000)}</td><td className="num">{inr(d.amount, { decimals: true })}</td></tr>)}</tbody></table></div>
        </details>
      ) : null}
      {err ? <p className="ib-bad" role="alert">{err}</p> : null}
      <div className="ib-row ib-wrap">
        <button type="button" className="eg-btn eg-btn--sm eg-btn--primary" onClick={make}
          disabled={busy || !page.canMake || !page.ready.dayReports || !page.ready.files || !check?.days.length}>
          {busy ? `Fetching ${check?.days.length ?? ''} reports from IEX…` : 'Make statement'}
        </button>
        {!page.canMake ? <span className="ib-note">Only an admin can make one.</span> : !page.ready.files ? <span className="ib-note">No file store is set up here.</span> : null}
      </div>
    </section>
  );
}

// The logo printed on statements and emails: uploaded once, kept in the billing file store. Made at most 480 px wide here,
// so emails and Word files stay small.
function Logo({ page, onChange }: { page: Page; onChange: (msg: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [v, setV] = useState(0);
  const upload = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true); setErr(null);
    try {
      const img = await createImageBitmap(f);
      const scale = Math.min(1, 400 / img.width), c = document.createElement('canvas');
      c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
      const g = c.getContext('2d')!;
      g.drawImage(img, 0, 0, c.width, c.height);
      // a logo with no see-through parts goes as JPEG, much smaller in an email
      const px = g.getImageData(0, 0, c.width, c.height).data;
      let clear = false;
      for (let i = 3; i < px.length; i += 4) if (px[i]! < 255) { clear = true; break; }
      const type = clear ? 'image/png' : 'image/jpeg';
      const blob = await new Promise<Blob | null>((ok) => c.toBlob(ok, type, 0.9));
      if (!blob) throw new Error('That image can’t be read.');
      await api('/api/iex-billing/logo', { method: 'POST', headers: { 'Content-Type': type }, body: blob });
      setV((x) => x + 1);
      onChange('The logo is saved. Statements made from now on, and emails, carry it.');
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <section className="eg-glass ib-card" aria-labelledby="ib-logo">
      <h2 className="ib-h2" id="ib-logo">Logo</h2>
      <div className="ib-row ib-wrap">
        {page.ready.logo ? <img className="ib-logo" src={`/api/iex-billing/logo?v=${v}`} alt="Aayuda logo" /> : <span className="ib-note">No logo yet: statements and emails go out without one.</span>}
      </div>
      <p className="ib-note">On every Word statement and at the top of every email. Issued by Aayuda Energy Ventures LLP.</p>
      {page.canMake ? (
        <label className="eg-btn eg-btn--sm eg-btn--ghost ib-upload">{busy ? 'Saving…' : page.ready.logo ? 'Replace logo…' : 'Upload logo…'}
          <input type="file" accept="image/png,image/jpeg" disabled={busy || !page.ready.files} onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ''; }} />
        </label>
      ) : null}
      {err ? <p className="ib-bad" role="alert">{err}</p> : null}
    </section>
  );
}

function Statements({ page, onEmail, onChange }: { page: Page; onEmail: (id: number | null) => void; onChange: (msg: string) => void }) {
  const [cancelling, setCancelling] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const cancel = async (s: Statement) => {
    setErr(null);
    try { await post({ action: 'cancel', id: s.id, reason }); setCancelling(null); setReason(''); onChange(`The statement of ${dShort(s.from)} – ${dLong(s.to)} is cancelled; its days can go on a new statement.`); }
    catch (e) { setErr((e as Error).message); }
  };
  return (
    <section className="eg-glass ib-card" aria-labelledby="ib-statements">
      <div className="ib-row ib-wrap ib-between">
        <h2 className="ib-h2" id="ib-statements">Statements</h2>
        {page.canMake ? <button type="button" className="eg-btn eg-btn--sm eg-btn--ghost" onClick={() => onEmail(null)}>Email without a statement…</button> : null}
      </div>
      {err ? <p className="ib-bad" role="alert">{err}</p> : null}
      {!page.statements.length ? <p className="ib-note">No statement yet for this plant.</p> : (
        <div className="ecv-table-wrap"><table className="ecv-table ib-table">
          <thead><tr><th>Period</th><th className="num">Energy</th><th className="num">Total</th><th>Emailed</th><th>Files</th><th /></tr></thead>
          <tbody>{page.statements.map((s) => (
            <tr key={s.id} className={s.cancelled ? 'ib-cancelled' : ''}>
              <td><b className="nowrap">{dShort(s.from)} – {dLong(s.to)}</b><div className="ib-note">{s.days} reports · made {s.createdAt}{s.createdBy ? ` by ${s.createdBy}` : ''}</div>
                {s.cancelled ? <div className="ib-note ib-why">Cancelled {s.cancelled.at}{s.cancelled.by ? ` by ${s.cancelled.by}` : ''}: {s.cancelled.reason}</div> : null}</td>
              <td className="num nowrap">{kwh(s.kwh)} kWh</td>
              <td className="num nowrap">{inr(s.amount, { decimals: true })}{!s.cancelled && s.paid > 0 ? <div className={`ib-note ${s.paid >= s.amount ? 'ib-paid' : ''}`}>{s.paid >= s.amount ? 'paid' : `${inr(s.paid)} paid`}</div> : null}</td>
              <td>{s.lastEmail ? <><span className="nowrap">{s.lastEmail.at}</span><div className="ib-note ib-why">to {s.lastEmail.to.join(', ')}{s.emails > 1 ? ` · ${s.emails} times` : ''}</div></> : <span className="ib-note">not yet</span>}</td>
              <td><div className="ib-row ib-wrap">
                <a className="ib-link" href={fileUrl(s.id, 'docx')}>Word</a>
                <a className="ib-link" href={fileUrl(s.id, 'pdf')}>PDF ({s.pages} pages)</a>
              </div></td>
              <td>
                <div className="ib-row ib-wrap">
                  {page.canMake && !s.cancelled ? <button type="button" className="eg-btn eg-btn--sm eg-btn--primary" onClick={() => onEmail(s.id)}>Email…</button> : null}
                  {page.canMake && !s.cancelled && cancelling !== s.id ? <button type="button" className="ib-link ib-bad" onClick={() => { setCancelling(s.id); setReason(''); setErr(null); }}>Cancel…</button> : null}
                </div>
                {cancelling === s.id ? (
                  <div className="ib-row ib-wrap ib-cancel">
                    <input className="eg-input" placeholder="Why it is cancelled" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} aria-label="Why the statement is cancelled" autoFocus />
                    <button type="button" className="eg-btn eg-btn--sm" disabled={reason.trim().length < 3} onClick={() => cancel(s)}>Cancel statement</button>
                    <button type="button" className="ib-link" onClick={() => setCancelling(null)}>Keep it</button>
                  </div>
                ) : null}
              </td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </section>
  );
}

interface Preview { subject: string; html: string; to: string[]; cc: string[]; from: string | null; mode: 'smtp' | 'test folder' | null; attachments: { name: string; bytes: number }[] }

// The email: who it goes to, the statement it carries (Word + PDF), the payment position as on a date (from the wallet),
// and optional funding for days to come. The body is built on the server; Preview shows exactly what will be sent.
function Composer({ page, plantLabel, statementId, onClose, onSent }: { page: Page; plantLabel: string; statementId: number | null; onClose: () => void; onSent: (msg: string) => void }) {
  const live = page.statements.filter((s) => !s.cancelled);
  const last = page.lastRecipients;
  const [sid, setSid] = useState(statementId == null ? '' : String(statementId));
  const [to, setTo] = useState(last?.to.join(', ') ?? '');
  const [cc, setCc] = useState(last?.cc.join(', ') ?? '');
  const [greeting, setGreeting] = useState(last?.greeting ?? '');
  const [subject, setSubject] = useState('');
  const st = live.find((s) => String(s.id) === sid) ?? null;
  const [asOn, setAsOn] = useState(st?.to ?? page.latest ?? page.today);
  const [fund, setFund] = useState(statementId == null);
  const [fFrom, setFFrom] = useState(page.advance.from);
  const [fTo, setFTo] = useState(page.advance.to);
  const [amount, setAmount] = useState(page.advance.suggestion ? String(page.advance.suggestion.amount / 100) : '');
  const [basis, setBasis] = useState(page.advance.suggestion?.basis ?? '');
  const [edited, setEdited] = useState(false);
  const [note, setNote] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState<null | 'preview' | 'send'>(null);
  const [err, setErr] = useState<string | null>(null);

  // any change means the preview is no longer what would be sent
  useEffect(() => { setPreview(null); }, [sid, to, cc, greeting, subject, asOn, fund, fFrom, fTo, amount, basis, note]);
  useEffect(() => { if (st) setAsOn(st.to); }, [sid]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!fund || !fFrom || !fTo || fTo < fFrom) return;
    let ok = true;
    api<{ suggestion: Suggestion | null }>(`/api/iex-billing?plant=${page.plant}&advanceFrom=${fFrom}&advanceTo=${fTo}`).then((r) => {
      if (ok && !edited && r.suggestion) { setAmount(String(r.suggestion.amount / 100)); setBasis(r.suggestion.basis); }
    }, () => {});
    return () => { ok = false; };
  }, [fund, fFrom, fTo, page.plant, edited]);
  // the preview shows the logo the email carries inline
  useEffect(() => {
    if (!page.ready.logo) return;
    let url: string | null = null, ok = true;
    fetch('/api/iex-billing/logo').then((r) => (r.ok ? r.blob() : null)).then((b) => {
      if (!b || !ok) return;
      const fr = new FileReader();
      fr.onload = () => { if (ok) { url = String(fr.result); setLogoUrl(url); } };
      fr.readAsDataURL(b);
    }, () => {});
    return () => { ok = false; };
  }, [page.ready.logo]);

  const body = () => ({
    plant: page.plant, statementId: sid || null, to, cc, greeting, subject, asOn, note,
    advance: fund ? { from: fFrom, to: fTo, amount, basis } : null,
  });
  const show = async () => {
    setBusy('preview'); setErr(null);
    try { setPreview(await post<Preview>({ action: 'email-preview', ...body() })); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  };
  const send = async () => {
    if (!preview) return;
    const who = `${preview.to.join(', ')}${preview.cc.length ? ` (CC ${preview.cc.join(', ')})` : ''}`;
    if (!window.confirm(`Send “${preview.subject}” to ${who}${preview.mode === 'smtp' ? ` from ${preview.from}` : ' (test copy: written to the test folder, not sent)'}?`)) return;
    setBusy('send'); setErr(null);
    try {
      const r = await post<{ id: number; where: string }>({ action: 'email-send', ...body() });
      onSent(r.where === 'smtp' ? `The email is sent to ${who}.` : `Test copy: the email was written to ${r.where}, not sent.`);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  };
  const html = preview ? (logoUrl ? preview.html.replace('cid:logo', logoUrl) : preview.html.replace(/<img src="cid:logo"[^>]*>/, '')) : '';
  const ready = to.trim() && (sid || fund || page.wallet.start);
  return (
    <section className="eg-glass ib-card ib-mail" id="ib-mail" aria-labelledby="ib-mail-h">
      <div className="ib-row ib-wrap ib-between">
        <h2 className="ib-h2" id="ib-mail-h">Email for {plantLabel}</h2>
        <button type="button" className="ib-link" onClick={onClose}>Close</button>
      </div>
      {!page.ready.mail ? <p className="ib-warn">Email isn’t set up on this server yet: SMTP_USER, SMTP_PASS (an app password of Aayuda’s Google Workspace mailbox) and MAIL_FROM go in its settings. You can still preview.</p>
        : page.ready.mail === 'test folder' ? <p className="ib-warn">Test copy: emails are written to a folder on this machine, never sent.</p>
        : <p className="ib-note">Sent from {page.ready.from}.</p>}
      <div className="ib-mailform">
        <label className="ib-field ib-full"><span>To (one or more addresses, separated by commas)</span><input className="eg-input" type="text" inputMode="email" value={to} onChange={(e) => setTo(e.target.value)} placeholder="name@client.com" autoFocus /></label>
        <label className="ib-field ib-full"><span>CC</span><input className="eg-input" type="text" inputMode="email" value={cc} onChange={(e) => setCc(e.target.value)} /></label>
        <label className="ib-field"><span>Dear …</span><input className="eg-input" value={greeting} maxLength={120} onChange={(e) => setGreeting(e.target.value)} placeholder="Sir/Madam" /></label>
        <label className="ib-field"><span>Statement attached</span>
          <select className="eg-input" value={sid} onChange={(e) => setSid(e.target.value)}>
            <option value="">None</option>
            {live.map((s) => <option key={s.id} value={s.id}>{dShort(s.from)} – {dLong(s.to)} · {inr(s.amount)}</option>)}
          </select></label>
        <label className="ib-field"><span>Payments as on</span><input className="eg-input" type="date" value={asOn} max={page.today} onChange={(e) => setAsOn(e.target.value)} /></label>
        <label className="ib-field ib-full"><span>Subject (leave empty for the usual one)</span><input className="eg-input" value={subject} maxLength={300} onChange={(e) => setSubject(e.target.value)} placeholder={preview?.subject ?? 'IEX Power Trading Statement – site – period'} /></label>
        <label className="ib-check ib-full"><input type="checkbox" checked={fund} onChange={(e) => setFund(e.target.checked)} /> Ask funding for days to come</label>
        {fund ? <>
          <label className="ib-field"><span>Funding from</span><input className="eg-input" type="date" value={fFrom} min={page.today} onChange={(e) => setFFrom(e.target.value)} /></label>
          <label className="ib-field"><span>to</span><input className="eg-input" type="date" value={fTo} min={fFrom} onChange={(e) => setFTo(e.target.value)} /></label>
          <label className="ib-field"><span>Amount (₹)</span><input className="eg-input num" inputMode="decimal" value={amount} onChange={(e) => { setAmount(e.target.value); setEdited(true); }} /></label>
          <label className="ib-field ib-full"><span>How it is worked out (in the email){edited ? <> · <button type="button" className="ib-link" onClick={() => setEdited(false)}>use the suggestion</button></> : null}</span>
            <input className="eg-input" value={basis} maxLength={500} onChange={(e) => { setBasis(e.target.value); setEdited(true); }} /></label>
        </> : null}
        <label className="ib-field ib-full"><span>Note (optional, added before “Regards”)</span><textarea className="eg-input ib-area" rows={2} value={note} maxLength={3000} onChange={(e) => setNote(e.target.value)} /></label>
      </div>
      {err ? <p className="ib-bad" role="alert">{err}</p> : null}
      <div className="ib-row ib-wrap">
        {/* step 1 is Preview (the main button until there is one); Send only sends what was previewed */}
        <button type="button" className={`eg-btn eg-btn--sm ${preview ? 'eg-btn--ghost' : 'eg-btn--primary'}`} onClick={show} disabled={busy != null || !(sid || fund || page.wallet.start)}>{busy === 'preview' ? 'Building…' : preview ? 'Preview again' : '1. Preview'}</button>
        <button type="button" className={`eg-btn eg-btn--sm ${preview ? 'eg-btn--primary' : 'eg-btn--ghost'}`} onClick={send} disabled={busy != null || !preview || !ready || !page.ready.mail || !page.canMake}>{busy === 'send' ? 'Sending…' : '2. Send'}</button>
        <span className="ib-note">{!page.ready.mail ? 'Email is not set up on this server.' : preview ? 'This is what will be sent. Changing anything above needs a new preview.' : 'Click Preview first. Send turns on once you have seen the email.'}</span>
      </div>
      {preview ? (
        <div className="ib-preview">
          <dl className="ib-head">
            <div><dt>From</dt><dd>{preview.from ?? '— (not set up)'}</dd></div>
            <div><dt>To</dt><dd>{preview.to.join(', ') || '—'}</dd></div>
            {preview.cc.length ? <div><dt>CC</dt><dd>{preview.cc.join(', ')}</dd></div> : null}
            <div><dt>Subject</dt><dd><b>{preview.subject}</b></dd></div>
            <div><dt>Attached</dt><dd>{preview.attachments.length ? preview.attachments.map((a) => `${a.name} (${kb(a.bytes)})`).join(' · ') : 'nothing'}</dd></div>
          </dl>
          <iframe title="Email preview" sandbox="" srcDoc={html} className="ib-frame" />
        </div>
      ) : null}
    </section>
  );
}

function Sent({ page }: { page: Page }) {
  if (!page.emails.length) return null;
  return (
    <section className="eg-glass ib-card" aria-labelledby="ib-sent">
      <details>
        <summary><b id="ib-sent">Emails</b> <span className="ib-note">{page.emails.length} for this plant</span></summary>
        <div className="ecv-table-wrap"><table className="ecv-table ib-table">
          <thead><tr><th>When</th><th>To</th><th>Subject</th><th>Result</th></tr></thead>
          <tbody>{page.emails.map((e) => (
            <tr key={e.id}>
              <td className="nowrap">{e.sentAt ?? e.createdAt}<div className="ib-note">{e.createdBy ? `by ${e.createdBy}` : ''}</div></td>
              <td className="ib-why">{e.to.join(', ')}{e.cc.length ? <div className="ib-note">CC {e.cc.join(', ')}</div> : null}</td>
              <td>{e.subject}</td>
              <td>{e.sentAt ? <span className="ib-paid">sent</span> : e.error ? <span className="ib-bad">not sent: {e.error}</span> : <span className="ib-note">sending…</span>}</td>
            </tr>
          ))}</tbody>
        </table></div>
      </details>
    </section>
  );
}
