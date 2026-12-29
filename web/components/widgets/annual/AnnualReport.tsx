import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { Folder } from '@/components/ui/Folder';
import { StatTile } from '@/components/ui/StatTile';
import { inr, rupees } from '@/lib/format';
import { monthLabel, monthName } from '@/lib/bill-month';
import { fyLabel, monthSpan, shortMonth, type AnnualSummary } from '@/lib/annual';
import { AnnualChart } from './AnnualChart';

// The annual summary's body, as in the design (Reports › Annual summary): status line, four tiles, month by month,
// then one row per month.

const MINUS = '−';
const signedPct = (v: number) => `${v > 0 ? '+' : v < 0 ? MINUS : ''}${inr(Math.abs(v), 2)}%`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function AnnualReport({ s, savings, plantName, monthHref }: {
  s: AnnualSummary;
  /** the user may see savings (view_savings): the Saved tile, the all-grid cost and the gap in the chart */
  savings: boolean;
  plantName: string;
  monthHref: (month: string) => string;
}) {
  const c = s.charges;
  const n = s.bills.length;
  const sv = savings ? s.savings : null;
  const hasOa = s.iex.kwh > 0 || s.solar.kwh > 0 || s.iex.rs > 0 || s.solar.rs > 0;
  const partSaved = sv && sv.bills < n ? ` · over ${sv.bills} of ${n} bills` : '';
  const hasKvah = s.consumptionBills > 0;
  const kvah = (v: number) => (hasKvah ? inr(v) : '—');

  return (
    <div className="ecv-stack ecv-annual">
      <h2 className="ecv-an-print-title">{plantName} · Annual electricity summary · {fyLabel(s.fy)}</h2>
      <div className="ecv-an-status">
        <Chip tone="accent">{n} of 12 bills read{s.span ? ` · ${monthSpan(s.span.from, s.span.to)}` : ''}</Chip>
        {s.notBilled ? <Chip tone="warning">{monthSpan(s.notBilled.from, s.notBilled.to)} not billed yet</Chip> : null}
        {s.missing.length ? <Chip tone="warning" title={s.missing.map(monthLabel).join(', ')}>No bill: {s.missing.map(shortMonth).join(', ')}</Chip> : null}
        {s.needsReview.length ? <Chip tone="warning" title="Read from the bill but not checked yet">Needs review: {s.needsReview.map(shortMonth).join(', ')}</Chip> : null}
        {s.incomplete.length ? <Chip tone="warning" title="The bill’s energy charge wasn’t read, so its total can’t be built: left out of the totals">Energy charge not read, left out: {s.incomplete.map(shortMonth).join(', ')}</Chip> : null}
        {s.unpriced.length ? <Chip tone="warning" title="No UPSLDC energy account for the OA month, so IEX and solar aren’t priced">IEX and solar not priced: {s.unpriced.map(shortMonth).join(', ')}</Chip> : null}
        <span className="ecv-an-status__note">Each bill is placed in the month its power was consumed. Totals cover the read bills only{hasOa ? '; open access is the month before, priced from IEX trades and solar generation' : ''}.</span>
      </div>

      <section className="ecv-an-tiles" aria-label="The year">
        <StatTile series="demand" label="Consumption" icon="gauge" date={`${plural(n, 'bill')} · ${fyLabel(s.fy)}`}
          value={hasKvah ? inr(s.consumptionKvah) : '—'} unit={hasKvah ? 'kVAh' : undefined}
          foot={!hasKvah ? 'These bills carry no ToD consumption table'
            : s.oaShare != null && s.oaShare > 0.0005
              ? `${inr(s.oaShare * 100, 1)}% met by open access · ${inr(s.gridKvah)} kVAh billed from the grid`
              : `${inr(s.gridKvah)} kVAh billed from the grid`} />
        <StatTile series="iex" label="Average cost" icon="calc" date={s.unpriced.length ? 'Over the bills with open access priced' : 'All sources, per unit consumed'}
          value={s.avgCost != null ? rupees(s.avgCost, 2) : '—'} unit={s.avgCost != null ? '/ kVAh' : undefined}
          foot={sv?.allGridPerKvah != null ? `${rupees(sv.allGridPerKvah, 2)} / kVAh if all of it came from the grid`
            : s.avgCost == null ? 'Needs the consumption on the bills' : undefined} />
        {sv ? (
          <div className="ecv-an-saved">
            <Folder>
              <div className="eg-overline ecv-on-folder-muted">Saved over the year</div>
              <div className="ecv-an-saved__value">{rupees(sv.savingsRs)}</div>
              <p className="ecv-on-folder-muted ecv-an-saved__note">
                {sv.pct != null ? `${inr(sv.pct * 100, 1)}% of the all-grid cost, ` : 'All-grid cost '}{rupees(sv.allGridRs)} · before the due-date rebate{partSaved}
              </p>
            </Folder>
          </div>
        ) : null}
      </section>

      <Card title="Month by month" sub={savings && s.savings
        ? 'What each consumption month cost, against the same power bought all from the grid · the shaded gap is what was saved'
        : hasOa ? 'What each consumption month cost: the DISCOM bill, IEX and solar' : 'What each consumption month’s DISCOM bill came to'}
        actions={
          <div className="eg-legend">
            {savings && s.savings ? <span><span className="eg-swatch" style={{ ['--sw' as string]: 'var(--series-grid)' }} />All from the grid</span> : null}
            <span><span className="eg-swatch" style={{ ['--sw' as string]: 'var(--ink)' }} />Paid: DISCOM bill{hasOa ? ' + IEX + solar' : ''}</span>
            {savings && s.savings ? <span><span className="eg-swatch ecv-an-swatch-gap" />Saved, ₹ lakh</span> : null}
          </div>
        }>
        <AnnualChart months={s.months} savings={savings} />
      </Card>

      <Card title="Monthly bills and savings" sub="One row per consumption month · each month opens on Savings & bill">
        <div className="ecv-table-wrap">
          <table className="ecv-table ecv-an-months">
            <thead>
              <tr><th>Month</th><th className="num">Consumption<small>kVAh</small></th><th className="num">From grid<small>kVAh</small></th>
                <th className="num">FPPA</th><th className="num">DISCOM bill</th><th className="num">IEX</th><th className="num">Solar</th>
                {savings ? <><th className="num">All-grid cost</th><th className="num">Saved</th></> : null}</tr>
            </thead>
            <tbody>
              {s.months.map((m) => {
                const b = m.bill;
                const dash = <td className="num">—</td>;
                if (!b) {
                  return (
                    <tr key={m.month} className="ecv-an-months__none">
                      <td>{monthLabel(m.month)}</td>{dash}{dash}{dash}
                      <td className="num">{m.state === 'missing' ? <Chip tone="warning">No bill</Chip>
                        : m.state === 'due' ? <Chip tone="warning">Bill due {monthName(m.dueIn).slice(0, 3)}</Chip> : 'Not yet'}</td>
                      {dash}{dash}{savings ? <>{dash}{dash}</> : null}
                    </tr>
                  );
                }
                if (b.incomplete) {
                  return (
                    <tr key={m.month} className="ecv-an-months__none">
                      <td><a href={monthHref(m.month)}>{monthLabel(m.month)}</a></td>{dash}{dash}
                      <td className="num">{b.fppaPct != null ? signedPct(b.fppaPct) : '—'}</td>
                      <td className="num"><Chip tone="warning" title="Left out of the totals">Energy charge not read</Chip></td>
                      {dash}{dash}{savings ? <>{dash}{dash}</> : null}
                    </tr>
                  );
                }
                const oa = b.kind === 'other' ? 'No OA' : b.noUpsldc ? 'Not priced' : null;
                return (
                  <tr key={m.month}>
                    <td>
                      <a href={monthHref(m.month)}>{monthLabel(m.month)}</a>
                      {b.status === 'needs_review' ? <> <Chip tone="warning">Needs review</Chip></> : null}
                    </td>
                    <td className="num">{b.consumptionKvah != null ? inr(b.consumptionKvah) : '—'}</td>
                    <td className="num">{b.gridKvah != null ? inr(b.gridKvah) : '—'}</td>
                    <td className="num">{b.fppaPct != null ? signedPct(b.fppaPct) : '—'}</td>
                    <td className="num">{rupees(b.charges.totalRs)}</td>
                    <td className="num">{b.iex ? rupees(b.iex.rs) : <span className="ecv-muted">{oa ?? '—'}</span>}</td>
                    <td className="num">{b.solar ? rupees(b.solar.rs) : <span className="ecv-muted">{oa ?? '—'}</span>}</td>
                    {savings ? <>
                      <td className="num">{b.allGridRs != null ? rupees(b.allGridRs) : '—'}</td>
                      <td className="num ecv-an-months__saved">{b.savingsRs != null && b.allGridRs
                        ? <>{rupees(b.savingsRs)}<small>{inr((b.savingsRs / b.allGridRs) * 100, 1)}%</small></> : '—'}</td>
                    </> : null}
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <td>{plural(n, 'bill')}</td><td className="num">{kvah(s.consumptionKvah)}</td><td className="num">{kvah(s.gridKvah)}</td><td />
                <td className="num">{rupees(c.totalRs)}</td><td className="num">{hasOa ? rupees(s.iex.rs) : '—'}</td><td className="num">{hasOa ? rupees(s.solar.rs) : '—'}</td>
                {savings ? <>
                  <td className="num">{s.savings ? rupees(s.savings.allGridRs) : '—'}</td>
                  <td className="num ecv-an-months__saved">{s.savings ? <>{rupees(s.savings.savingsRs)}{s.savings.pct != null ? <small>{inr(s.savings.pct * 100, 1)}%</small> : null}</> : '—'}</td>
                </> : null}
              </tr>
            </tfoot>
          </table>
        </div>
      </Card>
    </div>
  );
}

