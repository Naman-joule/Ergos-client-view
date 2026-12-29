import { inr, rupees } from '@/lib/format';
import { monthLabel, monthName } from '@/lib/bill-month';
import { rupeeTick, rupeeTicks, spendOf, type AnnualMonth } from '@/lib/annual';

// Month by month: what each consumption month cost (the DISCOM bill + IEX + solar) against the same power bought
// all from the grid. The gap between the two lines is what was saved, labelled in ₹ lakh. Months with no bill break
// the lines; the months still to be billed at the end of the year sit in a dashed "No bills yet" area.
// Server-rendered SVG: each month's figures are in a native tooltip, and the monthly table below is its table view.

const W = 1000, H = 262, LEFT = 66, RIGHT = 960, TOP = 20, BOTTOM = 230;

export function AnnualChart({ months, savings }: { months: AnnualMonth[]; savings: boolean }) {
  const step = (RIGHT - LEFT) / (months.length - 1);
  const x = (i: number) => LEFT + i * step;
  const pts = months.map((m, i) => {
    const b = m.bill && !m.bill.incomplete ? m.bill : null;
    const paid = b ? spendOf(b) : null;
    const grid = savings && b && b.allGridRs != null && paid != null ? b.allGridRs : null;
    return { i, m, paid, grid, saved: grid != null && paid != null ? grid - paid : null };
  });
  const values = pts.flatMap((p) => [p.paid, p.grid]).filter((v): v is number => v != null);
  const ticks = rupeeTicks(values);
  const lo = ticks[0]!, hi = ticks[ticks.length - 1]!;
  const y = (v: number) => BOTTOM - ((v - lo) / (hi - lo || 1)) * (BOTTOM - TOP);
  const r1 = (v: number) => Math.round(v * 10) / 10;

  // runs of consecutive months with a value: one path each, so a month with no bill breaks the line
  const runs = (key: 'paid' | 'grid') => {
    const out: typeof pts[] = [];
    let cur: typeof pts = [];
    for (const p of pts) {
      if (p[key] != null) cur.push(p);
      else if (cur.length) { out.push(cur); cur = []; }
    }
    if (cur.length) out.push(cur);
    return out;
  };
  const line = (run: typeof pts, key: 'paid' | 'grid') => run.map((p, k) => `${k ? 'L' : 'M'}${r1(x(p.i))} ${r1(y(p[key]!))}`).join(' ');
  const gaps = runs('grid').filter((r) => r.length > 1).map((r) =>
    `${line(r, 'grid')} ${[...r].reverse().map((p) => `L${r1(x(p.i))} ${r1(y(p.paid!))}`).join(' ')} Z`);

  // the months at the end of the year still to be billed
  let tail = months.length;
  while (tail > 0 && !months[tail - 1]!.bill && (months[tail - 1] as { state: string }).state !== 'missing') tail--;
  const pending = months.slice(tail);

  const billed = pts.filter((p) => p.paid != null);
  const pctSaved = billed.filter((p) => p.saved != null && p.grid).map((p) => p.saved! / p.grid!);
  const label = billed.length
    ? `Monthly cost, ${monthLabel(billed[0]!.m.month)} to ${monthLabel(billed[billed.length - 1]!.m.month)}`
      + (pctSaved.length ? `: paid ${Math.round(Math.min(...pctSaved) * 100)} to ${Math.round(Math.max(...pctSaved) * 100)} percent below the all-grid cost` : '')
      + (pending.length ? `; ${monthName(pending[0]!.month)} to ${monthName(pending[pending.length - 1]!.month)} have no bills yet` : '')
    : 'No bills in this year';

  return (
    <div className="ecv-an-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={LEFT - 10} x2={W - 10} y1={r1(y(t))} y2={r1(y(t))} className="ecv-an-chart__grid" />
            <text x={LEFT - 18} y={r1(y(t)) + 4} textAnchor="end" className="ecv-an-chart__tick">{rupeeTick(t)}</text>
          </g>
        ))}
        {pending.length ? (
          <g>
            <rect x={r1(x(tail) - step / 2 + 2)} y={TOP} width={r1(W - 10 - (x(tail) - step / 2 + 2))} height={BOTTOM - TOP} rx={10} className="ecv-an-chart__pending" />
            <text x={r1((x(tail) - step / 2 + W - 10) / 2)} y={(TOP + BOTTOM) / 2 + 4} textAnchor="middle" className="ecv-an-chart__tick">
              No bills yet · {monthName(pending[0]!.month)}{pending.length > 1 ? ` – ${monthName(pending[pending.length - 1]!.month)}` : ''}
            </text>
          </g>
        ) : null}
        {gaps.map((d, k) => <path key={k} d={d} className="ecv-an-chart__gap" />)}
        {runs('grid').map((r, k) => <path key={`g${k}`} d={line(r, 'grid')} className="ecv-an-chart__line ecv-an-chart__line--grid" />)}
        {runs('paid').map((r, k) => <path key={`p${k}`} d={line(r, 'paid')} className="ecv-an-chart__line ecv-an-chart__line--paid" />)}
        {pts.map((p) => {
          if (p.paid == null) return null;
          const cx = r1(x(p.i)), yp = r1(y(p.paid)), yg = p.grid != null ? r1(y(p.grid)) : null;
          const tip = `${monthLabel(p.m.month)}: ` + (p.grid != null
            ? `all from the grid ${rupees(p.grid)}, paid ${rupees(p.paid)}, saved ${rupees(p.saved!)} (${inr((p.saved! / p.grid) * 100, 1)}%)`
            : `paid ${rupees(p.paid)}`);
          const labelY = yg != null ? (yp - yg >= 18 ? (yp + yg) / 2 + 4 : yg - 10) : null;
          return (
            <g key={p.m.month} className="ecv-an-chart__month">
              <title>{tip}</title>
              <rect x={cx - step / 2} y={TOP} width={step} height={BOTTOM - TOP} fill="transparent" />
              {yg != null ? <line x1={cx} x2={cx} y1={yg} y2={yp} className="ecv-an-chart__drop" /> : null}
              {yg != null ? <circle cx={cx} cy={yg} r={4.5} className="ecv-an-chart__dot ecv-an-chart__dot--grid" /> : null}
              <circle cx={cx} cy={yp} r={4.5} className="ecv-an-chart__dot ecv-an-chart__dot--paid" />
              {labelY != null ? <text x={cx} y={r1(labelY)} textAnchor="middle" className="ecv-an-chart__saved">{inr(p.saved! / 1e5, 1)} L</text> : null}
            </g>
          );
        })}
        {months.map((m, i) => {
          // why a month in the year has no point: no bill, its energy charge wasn't read, or its open access isn't priced
          const why = !m.bill ? (m.state === 'missing' ? 'No bill' : null)
            : m.bill.incomplete ? 'Not read' : pts[i]!.paid == null ? 'Not priced' : null;
          return (
            <g key={m.month}>
              <text x={r1(x(i))} y={252} textAnchor="middle" className={pts[i]!.paid != null ? 'ecv-an-chart__month-label' : 'ecv-an-chart__tick'}>{monthName(m.month).slice(0, 3)}</text>
              {why ? <text x={r1(x(i))} y={BOTTOM - 8} textAnchor="middle" className="ecv-an-chart__tick">{why}</text> : null}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
