'use client';
import { useState } from 'react';
import type { SeriesKey } from '@/lib/ui/ergos';
import { humanize, shapeSeries, shortX, tickIndexes, type Cell, type NlChart, type NlResult } from '@/lib/nl';
import { toCsv } from '@/lib/csv';
import { compact } from '@/lib/format';
import { LineChart } from '@/components/charts/LineChart';
import { Heatmap } from '@/components/charts/Heatmap';
import { Icon } from '@/components/ui/Icon';
import { BarChart } from './BarChart';

const SLOTS: SeriesKey[] = ['iex', 'solar', 'grid', 'hydro', 'battery', 'wind', 'gov', 'demand'];
const NUM = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
const cellText = (v: Cell) => (v == null ? '—' : typeof v === 'number' ? NUM.format(v) : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v));
const axisFmt = (v: number) => (Math.abs(v) >= 1000 ? compact(v) : NUM.format(v));
const TABLE_ROWS = 50;

function Chart({ r, chart }: { r: NlResult; chart: NlChart }) {
  if (chart.type === 'kpi') {
    const row = r.rows[0];
    const cols = (chart.y.length ? chart.y : r.columns).filter((c) => r.columns.includes(c)).slice(0, 4);
    if (!row || !cols.length) return null;
    return (
      <div className="ecv-ask__kpis">
        {cols.map((c, k) => (
          <div key={c} className="eg-stat" data-series={SLOTS[k % SLOTS.length]}>
            <div className="eg-stat__top"><span className="eg-stat__label">{humanize(c)}</span></div>
            <div className="eg-stat__value">{cellText(row[r.columns.indexOf(c)] ?? null)}</div>
          </div>
        ))}
      </div>
    );
  }
  if (chart.type === 'table') return null;
  const shaped = shapeSeries(r.columns, r.rows, chart);
  if (!shaped) return null;
  const slotted = shaped.series.map((s, k) => ({ ...s, slot: SLOTS[k % SLOTS.length]! }));
  const xLabel = (i: number) => shortX(shaped.x[i] ?? '');
  const ticks = tickIndexes(shaped.x.length, shaped.x.length > 40 ? 8 : 10);
  if (chart.type === 'heatmap' && slotted.length > 1) {
    const rows = slotted.map((s) => ({ label: s.label, values: s.values.map((v) => v ?? 0) }));
    return <Heatmap rows={rows} max={Math.max(...rows.flatMap((x) => x.values))} />;
  }
  const legend = slotted.length > 1 ? (
    <ul className="ecv-ask__legend">
      {slotted.map((s) => <li key={s.key}><span className="eg-swatch" data-series={s.slot} />{s.label}</li>)}
    </ul>
  ) : null;
  if (chart.type === 'line' || (chart.type === 'heatmap' && shaped.x.length > 1)) {
    return (
      <>
        {legend}
        <LineChart series={slotted} xLabel={xLabel} title={(i) => shaped.x[i] ?? ''} unit=""
          ticks={ticks.map((i) => ({ i, label: xLabel(i) }))} fmt={axisFmt} aria={chart.title} />
      </>
    );
  }
  return (
    <>
      {legend}
      <BarChart x={shaped.x} series={slotted} stacked={chart.type === 'stacked_bar'} fmt={axisFmt}
        xLabel={xLabel} ticks={shaped.x.length > 12 ? tickIndexes(shaped.x.length, 10) : shaped.x.map((_, i) => i)} aria={chart.title} />
    </>
  );
}

function download(r: NlResult, title: string) {
  const csv = toCsv(r.columns, r.rows.map((row) => row.map((v) => (typeof v === 'boolean' ? String(v) : v))));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `${(title || 'ask-ergos').replace(/[^\w-]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'ask-ergos'}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** A query result: chart (when the plan fits the columns), the rows and the assumptions. The SQL is never shown. */
export function ResultView({ r }: { r: NlResult }) {
  const [all, setAll] = useState(false);
  const chart = r.chart;
  const title = chart?.title || 'Result';
  const shown = all ? r.rows : r.rows.slice(0, TABLE_ROWS);
  const tableFirst = !chart || chart.type === 'table';
  const more = r.rows.length > TABLE_ROWS && !all ? (
    <button type="button" className="eg-btn eg-btn--ghost eg-btn--sm" onClick={() => setAll(true)}>Show all {r.rows.length} rows</button>
  ) : null;
  const table = r.rows.length ? (<>
    <div className="ecv-table-wrap ecv-ask__table">
      <table className="ecv-table">
        <thead><tr>{r.columns.map((c) => <th key={c} scope="col">{humanize(c)}</th>)}</tr></thead>
        <tbody>
          {shown.map((row, i) => (
            <tr key={i}>{row.map((v, j) => <td key={j} className={typeof v === 'number' ? 'ecv-ask__num' : undefined}>{cellText(v)}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
    {more}
  </>) : <p className="eg-muted">No rows matched.</p>;

  return (
    <section className="eg-glass ecv-card ecv-ask__result">
      <div className="eg-card__head">
        <div>
          <h3 className="eg-card__title">{title}</h3>
          <p className="eg-card__sub">
            {r.row_count} row{r.row_count === 1 ? '' : 's'}
            {r.truncated ? ` (first ${r.rows.length} kept)` : ''}
            {r.as_of ? ` · data as of ${new Date(r.as_of).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : r.cached ? ' · saved query, re-run on live data' : ''}
          </p>
        </div>
        {r.rows.length ? (
          <div className="eg-row">
            <button type="button" className="eg-btn eg-btn--sm" onClick={() => download(r, title)}><Icon name="download" size={14} />CSV</button>
          </div>
        ) : null}
      </div>
      {!tableFirst && r.rows.length ? <Chart r={r} chart={chart!} /> : null}
      {r.assumptions.length ? (
        <ul className="ecv-ask__assumptions">{r.assumptions.map((a) => <li key={a}>{a}</li>)}</ul>
      ) : null}
      {tableFirst ? table : (
        <details className="ecv-ask__more"><summary>Data ({r.row_count} row{r.row_count === 1 ? '' : 's'})</summary>{table}</details>
      )}
    </section>
  );
}
