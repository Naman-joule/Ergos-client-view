'use client';

// The IEX obligation reports (DOR) for the whole open-access month, in every market the plant trades (DAM, RTM, GDAM).
// The month shows totals and a table by market, then one row per delivery date and market. Picking a row shows that
// report as IEX's Daily Obligation Summary Report, two sheets laid out like the PDF: page 1 (the summary, charges, fees,
// GST, total and remarks) and page 2 (the daily trade report, 96 blocks in two columns, with the total and the
// authorised signatory). IEX prints money paid as a minus; the report keeps those signs. The tiles show what was paid
// as positive amounts. Data comes from /api/iex-obligation.

import { useEffect, useRef, useState, type Ref } from 'react';
import { StatTile } from '@/components/ui/StatTile';
import { inr } from '@/lib/format';

interface Line { label: string; value: number }
interface Block { period: string; qtyMw: number; rate: number; amount: number }
interface Day {
  date: string; market: string; entityId: string | null; entityName: string | null;
  portfolioId: string | null; portfolioName: string | null; buyMwh: number; sellMwh: number;
  fundsPayinPayout: number; charges: Line[]; fees: number; gst: Line[]; total: number; remarks: string[]; blocks: Block[];
}
interface MarketTotals {
  market: string; daysReported: number; buyMwh: number; sellMwh: number; fundsPayinPayout: number; totalAllIn: number;
}
interface Report {
  ok: true; title: string; entityId: string | null; entityName: string | null; portfolioId: string; portfolioName: string | null;
  signatory: { Name?: string; Designation?: string } | null;
  month: string; from: string; to: string; daysInMonth: number; daysReported: number;
  markets: MarketTotals[];
  totalBuyMwh: number; totalSellMwh: number; totalFundsPayinPayout: number; totalAllIn: number; days: Day[];
}
type State = { status: 'idle' } | { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; report: Report };

/** IEX's sign: a minus is money paid, as the report prints it */
const signed = (v: number) => (v < 0 ? `-${inr(Math.abs(v), 2)}` : inr(v, 2));
/** What was paid, as a positive amount */
const paid = (v: number) => `₹${inr(Math.abs(v), 2)}`;
/** A day and market pair picks one report */
const keyOf = (d: Day) => `${d.date}|${d.market}`;

export function IexObligation({ plantId, month }: { plantId: number; month: string }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<State>({ status: 'idle' });
  const [picked, setPicked] = useState<string | null>(null);
  const reportRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (picked) reportRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [picked]);

  async function load() {
    setState({ status: 'loading' });
    try {
      const res = await fetch(`/api/iex-obligation?plant=${plantId}&month=${month}`, { cache: 'no-store' });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.ok) {
        setState({ status: 'error', message: body?.error ?? `The report could not be loaded (${res.status}).` });
        return;
      }
      setState({ status: 'ready', report: body as Report });
    } catch {
      setState({ status: 'error', message: 'The report could not be loaded. Check the connection and try again.' });
    }
  }

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next && state.status !== 'ready') void load();
  }

  const report = state.status === 'ready' ? state.report : null;
  const day = report?.days.find((d) => keyOf(d) === picked) ?? null;

  return (
    <div className="ecv-iex-obligation">
      <button type="button" className="eg-btn eg-btn--sm" aria-expanded={open} onClick={toggle}>
        {open ? 'Hide IEX obligation report' : 'View IEX obligation report'}
      </button>
      {open ? (
        <div className="ecv-iex-obligation__panel">
          {state.status === 'loading' || state.status === 'idle' ? <p className="eg-muted">Loading the IEX reports for the month…</p> : null}
          {state.status === 'error' ? <p className="eg-muted">{state.message}</p> : null}
          {report ? (
            <>
              <p className="eg-card__sub">
                {report.entityName ? `${report.entityName} · ` : ''}Portfolio {report.portfolioId}{report.portfolioName ? ` (${report.portfolioName})` : ''} · {report.from} to {report.to} · {report.daysReported} of {report.daysInMonth} days in the reports
              </p>
              <div className="ecv-iex-obligation__tiles">
                <StatTile series="iex" label="IEX bought" icon="exchange" date={report.month}
                  value={inr(report.totalBuyMwh, 3)} unit="MWh" foot={marketsLine(report.markets)} />
                <StatTile series="iex" label="Paid for energy" icon="exchange" date={report.month}
                  value={paid(report.totalFundsPayinPayout)} />
                <StatTile series="grid" label="Charges, fees and GST" icon="grid" date={report.month}
                  value={paid(report.totalAllIn - report.totalFundsPayinPayout)} />
                <StatTile series="iex" label="Total paid" icon="exchange" date={report.month}
                  value={paid(report.totalAllIn)} foot="Before CSS on the settled units" />
              </div>

              <div className="ecv-table-wrap">
                <table className="ecv-table ecv-table--compact">
                  <thead><tr><th>Market</th><th className="num">Days</th><th className="num">Bought MWh</th><th className="num">Sold MWh</th><th className="num">Funds payin (−) / payout (+)</th><th className="num">Total</th></tr></thead>
                  <tbody>
                    {report.markets.map((k) => (
                      <tr key={k.market}>
                        <td><b>{k.market}</b></td>
                        <td className="num">{k.daysReported}</td>
                        <td className="num">{inr(k.buyMwh, 3)}</td>
                        <td className="num">{inr(k.sellMwh, 3)}</td>
                        <td className="num">{signed(k.fundsPayinPayout)}</td>
                        <td className="num">{signed(k.totalAllIn)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="ecv-table-wrap">
                <table className="ecv-table ecv-table--compact">
                  <thead><tr><th>Delivery date</th><th>Market</th><th className="num">Bought MWh</th><th className="num">Sold MWh</th><th className="num">Funds payin (−) / payout (+)</th><th className="num">Total</th></tr></thead>
                  <tbody>
                    {report.days.map((d) => (
                      <tr key={keyOf(d)} className={keyOf(d) === picked ? 'ecv-row--picked' : undefined}>
                        <td><button type="button" className="eg-btn eg-btn--sm" aria-pressed={keyOf(d) === picked} onClick={() => setPicked(keyOf(d) === picked ? null : keyOf(d))}>{d.date}</button></td>
                        <td>{d.market}</td>
                        <td className="num">{inr(d.buyMwh, 3)}</td>
                        <td className="num">{inr(d.sellMwh, 3)}</td>
                        <td className="num">{signed(d.fundsPayinPayout)}</td>
                        <td className="num">{signed(d.total)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="eg-muted ecv-footnote">IEX lists a market only for the days it has a report for. Days with no trades in a market are not in its list.</p>

              {day ? <DailyReport ref={reportRef} day={day} report={report} /> : null}
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** "DAM 3 days · RTM 24 days · GDAM 2 days", for the bought tile's foot */
function marketsLine(markets: MarketTotals[]) {
  return markets.filter((k) => k.daysReported > 0).map((k) => `${k.market} ${k.daysReported}d`).join(' · ') || 'No trades';
}

/** One delivery date in one market, laid out as IEX's Daily Obligation Summary Report: page 1 and page 2, as two sheets. */
function DailyReport({ day, report, ref }: { day: Day; report: Report; ref?: Ref<HTMLDivElement> }) {
  const entityId = day.entityId ?? report.entityId;
  const entityName = day.entityName ?? report.entityName;
  const portfolioId = day.portfolioId ?? report.portfolioId;
  const portfolioName = day.portfolioName ?? report.portfolioName;
  const left = day.blocks.slice(0, 48);
  const right = day.blocks.slice(48);
  const tradeMwh = day.buyMwh + day.sellMwh;

  return (
    <div ref={ref} className="ecv-iex-day">
      {/* Page 1: the summary */}
      <section className="ecv-iex-page" aria-label={`${report.title}, ${day.market}, page 1, ${day.date}`}>
        <header className="ecv-iex-page__head">
          <h4>{report.title.toUpperCase()}</h4>
          <span>REPORT - I · {day.market}</span>
        </header>
        <dl className="ecv-iex-page__meta">
          <div><dt>Delivery Date</dt><dd>{day.date}</dd></div>
          <div><dt>Market</dt><dd>{day.market}</dd></div>
          <div><dt>Entity ID</dt><dd>{entityId ?? '—'}</dd></div>
          <div><dt>Entity Name</dt><dd>{entityName ?? '—'}</dd></div>
          <div><dt>Portfolio Code</dt><dd>{portfolioId ?? '—'}</dd></div>
          <div><dt>Portfolio Name</dt><dd>{portfolioName ?? '—'}</dd></div>
        </dl>
        <table className="ecv-iex-page__summary">
          <tbody>
            <tr className="ecv-iex-page__lead"><th>Funds Payin(−) / Payout(+)</th><td>{signed(day.fundsPayinPayout)}</td></tr>
            <tr className="ecv-iex-page__group"><th colSpan={2}>Charges</th></tr>
            {day.charges.map((c) => (
              <tr key={c.label}><td className="ecv-iex-page__sub">{c.label}</td><td>{signed(c.value)}</td></tr>
            ))}
            <tr className="ecv-iex-page__lead"><th>Fees</th><td>{signed(day.fees)}</td></tr>
            <tr className="ecv-iex-page__group"><th colSpan={2}>GST</th></tr>
            {day.gst.map((g) => (
              <tr key={g.label}><td className="ecv-iex-page__sub">{g.label}</td><td>{signed(g.value)}</td></tr>
            ))}
            <tr className="ecv-iex-page__total"><th>Total</th><td>{signed(day.total)}</td></tr>
          </tbody>
        </table>
        {day.remarks.length ? (
          <div className="ecv-iex-page__remarks">
            <b>Remarks :</b>
            {day.remarks.map((r) => <p key={r}>{r}</p>)}
          </div>
        ) : null}
        <p className="ecv-iex-page__foot">** This is a computer generated report. Page 1 of 2</p>
      </section>

      {/* Page 2: the daily trade report */}
      <section className="ecv-iex-page" aria-label={`${report.title}, ${day.market}, page 2, ${day.date}`}>
        <header className="ecv-iex-page__head">
          <h4>{report.title.toUpperCase()}</h4>
          <span>REPORT - I · {day.market}</span>
        </header>
        <h5 className="ecv-iex-page__sub-title">Daily Trade Report · {day.date} · {day.market}</h5>
        <div className="ecv-iex-page__scroll">
          <table className="ecv-iex-trades">
            <thead>
              <tr>
                <th>Period</th><th className="num">Qty in MW</th><th className="num">Rate/MWh</th><th className="num">Amount in ₹</th>
                <th>Period</th><th className="num">Qty in MW</th><th className="num">Rate/MWh</th><th className="num">Amount in ₹</th>
              </tr>
            </thead>
            <tbody>
              {left.map((l, i) => {
                const r = right[i];
                return (
                  <tr key={l.period}>
                    <BlockCells b={l} />
                    {r ? <BlockCells b={r} /> : <><td /><td /><td /><td /></>}
                  </tr>
                );
              })}
              <tr className="ecv-iex-trades__total">
                <th>Total (Buy + Sell)</th>
                <td className="num">{inr(tradeMwh, 4)}</td>
                <td />
                <td className="num">{signed(day.fundsPayinPayout)}</td>
                <td colSpan={4} />
              </tr>
            </tbody>
          </table>
        </div>
        {report.signatory ? (
          <div className="ecv-iex-page__sign">
            <b>Authorised Signatory</b>
            <p>Name : {report.signatory.Name}</p>
            <p>Designation : {report.signatory.Designation}</p>
          </div>
        ) : null}
        <p className="ecv-iex-page__foot">** This is a computer generated report. Page 2 of 2</p>
      </section>
    </div>
  );
}

/** One trade block: period, quantity (highlighted when traded), rate and amount. */
function BlockCells({ b }: { b: Block }) {
  const traded = b.qtyMw !== 0;
  return (
    <>
      <td>{b.period}</td>
      <td className={`num${traded ? ' ecv-iex-trades__traded' : ''}`}>{inr(b.qtyMw, 2)}</td>
      <td className="num">{inr(b.rate, 2)}</td>
      <td className="num">{signed(b.amount)}</td>
    </>
  );
}
