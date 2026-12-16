import Link from 'next/link';
import type { CostColumn } from './BillCharts';
import { rupees, shortRs } from '@/lib/format';

// Billing months as rows, one per month, all on one scale. Each row: the month, its status and average ₹/kWh, the
// total, a bar of the month's cost by source, and the amount for Grid, IEX and Solar under it. For a billed month the
// total is the DISCOM bill as read, to the rupee, and Grid is the grid energy at the ToD rates. A month with no bill yet
// is an estimate from the meter, faded. A row with data links to that month's breakdown. Called from app/billing/page.tsx.

const total = (c: CostColumn) => c.parts.reduce((s, p) => s + p.value, 0);

export function BillRows({ columns, selected, aria }: { columns: CostColumn[]; selected?: string; aria: string }) {
  const max = Math.max(...columns.map(total), 1);
  return (
    <ol className="ecv-bill-rows" aria-label={aria}>
      {columns.map((c) => {
        const t = total(c);
        const isSel = selected === c.id;
        const status = c.empty ? 'No meter data' : c.basis === 'bill' ? 'Billed' : 'Estimate, no bill yet';
        const body = (
          <>
            <span className="ecv-bill-rows__head">
              <span className="ecv-bill-rows__lab">
                {c.label}
                <small className="ecv-bill-rows__sub">{status}</small>
              </span>
              <span className="ecv-bill-rows__rate">{c.rate != null ? `₹${c.rate.toFixed(2)}/kWh` : '—'}</span>
              {c.empty ? <span className="ecv-bill-rows__tot" /> : c.billRs != null ? (
                <span className="ecv-bill-rows__tot">{rupees(c.billRs)}<small className="ecv-bill-rows__totsub">Total bill</small></span>
              ) : (
                <span className="ecv-bill-rows__tot">{shortRs(t)}<small className="ecv-bill-rows__totsub">All sources, estimate</small></span>
              )}
            </span>
            {c.empty ? <span className="ecv-bill-rows__none">No meter data</span> : (
              <>
                <span className="ecv-bill-rows__bar" role="img" aria-label={c.parts.map((p) => `${p.label} ${shortRs(p.value)}`).join(', ')}>
                  {c.parts.map((p) => p.value > 0 ? (
                    <i key={p.key} data-series={p.slot} style={{ width: `${(p.value / max) * 100}%` }} />
                  ) : null)}
                </span>
                <span className="ecv-bill-rows__figs">
                  {c.parts.map((p) => (
                    <span key={p.key} className="ecv-bill-rows__fig">
                      <i data-series={p.slot} />
                      {p.label}
                      <b>{rupees(p.value)}</b>
                    </span>
                  ))}
                </span>
              </>
            )}
          </>
        );
        const cls = 'ecv-bill-rows__row' + (c.basis === 'estimate' ? ' is-est' : '');
        return (
          <li key={c.id} title={c.title}>
            {c.href ? (
              <Link className={cls} href={c.href} scroll={false} aria-current={isSel ? 'true' : undefined}>{body}</Link>
            ) : (
              <div className={cls} aria-current={isSel ? 'true' : undefined}>{body}</div>
            )}
          </li>
        );
      })}
    </ol>
  );
}
