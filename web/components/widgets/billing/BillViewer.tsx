'use client';

import { useEffect, useRef, useState } from 'react';
import type { BillFigure, BillFile } from '@/lib/queries/bill-reading';
import type { AuditRow } from '@/lib/bill-audit';
import { auditSummary } from '@/lib/bill-audit';
import { inr } from '@/lib/format';
import { Card } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { Icon } from '@/components/ui/Icon';
import { figureLabel, useBillHighlight } from './BillHighlight';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLabel = (m: string) => `${MON[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;

// the page image's zoom steps; 100% is the page's width in the card
const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3];
const FIT = ZOOMS.indexOf(1);

export function BillViewer({
  plantName,
  month,
  files,
  filesHref,
  ftpReady,
  isAdmin,
}: {
  plantName: string;
  month: string | null;
  files: BillFile[];
  filesHref: string;
  ftpReady: boolean;
  isAdmin: boolean;
}) {
  const { figures, pages, selected, clear, audit, auditOn, toggleAudit } = useBillHighlight();
  const [idx, setIdx] = useState(0);
  const [pg, setPg] = useState(1);
  const [zoomAt, setZoomAt] = useState(FIT);
  const markRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const active = files[Math.min(idx, Math.max(0, files.length - 1))] ?? null;
  const fileUrl = active ? `/api/electricity-bills/file?id=${active.id}` : null;
  const mLabel = month ? monthLabel(month) : null;

  // every marked figure, with where it is printed; the last one clicked decides the file and page shown
  const marked = selected
    .map((s) => ({ ...s, fig: figures.find((f) => f.key === s.key) ?? null }));
  const last: BillFigure | null = marked.at(-1)?.fig ?? null;
  useEffect(() => {
    if (!last) return;
    setPg(last.page);
    const i = files.findIndex((f) => f.original_name === last.file);
    if (i >= 0) setIdx(i);
  }, [last, files]);

  const activePages = active ? pages.filter((p) => p.bill_id === active.id) : [];
  const page = activePages.find((p) => p.page === pg) ?? activePages[0] ?? null;
  // the marks on the page shown
  const onThisPage = (f: BillFigure | null) => !!f && !!page && f.file === active?.original_name && f.page === page.page;
  const lastMarked = marked.at(-1)?.fig ?? null;
  // Zoom in on the figure clicked last: the step that makes it about a third of the box's width (100% to 300%),
  // then centre it in the box. Clearing the marks fits the page again.
  useEffect(() => {
    if (!marked.length) { setZoomAt(FIT); return; }
    if (!lastMarked || !onThisPage(lastMarked)) return;
    const want = Math.min(3, Math.max(1, 0.32 / Math.max(lastMarked.w, 0.01)));
    let at = FIT;
    ZOOMS.forEach((z, i) => { if (z <= want) at = i; });
    setZoomAt(at);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, page?.page, active?.id]);
  useEffect(() => {
    const box = scrollRef.current, mark = markRef.current;
    if (!box || !mark || !onThisPage(lastMarked)) return;
    const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const id = requestAnimationFrame(() => {
      const b = box.getBoundingClientRect(), m = mark.getBoundingClientRect();
      box.scrollTo({
        left: box.scrollLeft + (m.left - b.left) - (b.width - m.width) / 2,
        top: box.scrollTop + (m.top - b.top) - (b.height - m.height) / 2,
        behavior: smooth ? 'smooth' : 'auto',
      });
      const r = box.getBoundingClientRect();
      if (r.top < 0 || r.bottom > window.innerHeight) box.scrollIntoView({ block: 'nearest', behavior: smooth ? 'smooth' : 'auto' });
    });
    return () => cancelAnimationFrame(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, page?.page, active?.id, zoomAt]);

  const zoom = ZOOMS[zoomAt] ?? 1;

  const actions = (
    <>
      {audit.length ? (
        <button type="button" className="eg-btn eg-btn--sm" aria-pressed={auditOn} onClick={toggleAudit}
          aria-label="Audit the bill: match its figures against the app's bill">
          {auditOn ? 'Hide audit' : 'Audit'}
        </button>
      ) : null}
      {files.length > 1 ? (
        <div className="eg-seg eg-seg--sm" role="group" aria-label="Bill files">
          {files.map((f, i) => (
            <button
              key={f.id}
              type="button"
              aria-pressed={active?.id === f.id}
              onClick={() => setIdx(i)}
              title={f.original_name}
            >
              File {i + 1}
            </button>
          ))}
        </div>
      ) : null}
      {active && fileUrl && ftpReady ? (
        <>
          <a className="ecv-sheet ecv-sheet--pdf" href={fileUrl} target="_blank" rel="noopener">
            <Icon name="eye" size={13} />Open
          </a>
          <a
            className="ecv-sheet"
            href={`${fileUrl}&download=1`}
            download
            aria-label={`Download ${active.original_name}`}
            title={`Download ${active.original_name}`}
          >
            <Icon name="download" size={13} />
          </a>
        </>
      ) : null}
    </>
  );

  const sub = (
    <>
      {plantName}
      {mLabel ? ` · ${mLabel}` : ''}
      {active ? <> · <span className="ecv-billview__name" title={active.original_name}>{active.original_name}</span></> : null}
      {' · '}<a href={filesHref}>All bills</a>
    </>
  );

  return (
    <Card title="Actual DISCOM bill" sub={sub} actions={actions} className="ecv-billview__card">
      {active && page ? (
        <div className="ecv-billview__pages">
          {auditOn ? <AuditPanel audit={audit} /> : null}
          {marked.length === 0 ? (
            <p className="ecv-billview__hint">
              Click a figure in Realised savings or By ToD slot to see where it is printed on the bill. Click more to mark them all.
            </p>
          ) : (
            <div className="ecv-billview__marks">
              <ul className="ecv-billview__list">
                {marked.map((m) => (
                  <li key={m.key}>
                    <span className="ecv-billview__swatch" aria-hidden />
                    {figureLabel(m.key)}: <b>{m.text}</b>
                    {m.fig
                      ? onThisPage(m.fig) ? null : <span className="eg-muted"> · printed on {m.fig.file}, page {m.fig.page}</span>
                      : <span className="eg-muted"> · not placed on the bill; re-read this month to place it</span>}
                  </li>
                ))}
              </ul>
              <button type="button" className="eg-btn eg-btn--sm" onClick={clear}>Clear marks</button>
            </div>
          )}

          <div className="ecv-billview__controls">
            {activePages.length > 1 ? (
              <div className="eg-seg eg-seg--sm" role="group" aria-label="Bill pages">
                {activePages.map((p) => (
                  <button key={p.page} type="button" aria-pressed={page.page === p.page} onClick={() => setPg(p.page)}>
                    Page {p.page}
                  </button>
                ))}
              </div>
            ) : null}
            <div className="ecv-billview__zoom" role="group" aria-label="Zoom">
              <button type="button" className="eg-btn eg-btn--sm" aria-label="Zoom out"
                disabled={zoomAt === 0} onClick={() => setZoomAt((z) => Math.max(0, z - 1))}>−</button>
              <button type="button" className="eg-btn eg-btn--sm" aria-label="Fit the page to the card"
                onClick={() => setZoomAt(FIT)}>{Math.round(zoom * 100)}%</button>
              <button type="button" className="eg-btn eg-btn--sm" aria-label="Zoom in"
                disabled={zoomAt === ZOOMS.length - 1} onClick={() => setZoomAt((z) => Math.min(ZOOMS.length - 1, z + 1))}>+</button>
            </div>
          </div>

          <div className="ecv-billview__scroll" ref={scrollRef}>
            <div className="ecv-billview__page" style={{ width: `${zoom * 100}%` }}>
              <img
                key={`${active.id}-${page.page}`}
                src={`/api/electricity-bills/page?id=${active.id}&page=${page.page}`}
                width={page.width}
                height={page.height}
                alt={`${active.original_name}, page ${page.page} of ${activePages.length}`}
              />
              {marked.map((m) => (m.fig && onThisPage(m.fig) ? (
                <div
                  key={m.key}
                  ref={m.key === marked.at(-1)?.key ? markRef : undefined}
                  className="ecv-billview__mark"
                  aria-hidden
                  style={{
                    left: `${m.fig.x * 100}%`,
                    top: `${m.fig.y * 100}%`,
                    width: `${m.fig.w * 100}%`,
                    height: `${m.fig.h * 100}%`,
                  }}
                />
              ) : null))}
              {auditOn ? audit.map((a) => {
                const fig = figures.find((f) => f.key === a.key) ?? null;
                if (a.status === 'unchecked' || !fig || !onThisPage(fig)) return null;
                return (
                  <div
                    key={`audit:${a.key}`}
                    className={`ecv-billview__mark ecv-billview__mark--${a.status}`}
                    aria-hidden
                    title={`${a.label}: ${a.status === 'match' ? 'matches' : 'does not match'} the app`}
                    style={{ left: `${fig.x * 100}%`, top: `${fig.y * 100}%`, width: `${fig.w * 100}%`, height: `${fig.h * 100}%` }}
                  />
                );
              }) : null}
            </div>
          </div>
        </div>
      ) : !ftpReady ? (
        <Empty title="Bill preview is not set up on the server" icon="file">
          {isAdmin ? 'Set ELECTRICITY_BILL_FTP_URL to view uploaded DISCOM bills here.' : 'Ask your Joulewise contact to enable bill file access.'}
        </Empty>
      ) : !active || !fileUrl ? (
        <Empty title={mLabel ? `No bill file uploaded for ${mLabel}` : 'No bill file uploaded yet'} icon="receipt">
          <a href={filesHref}>{isAdmin ? 'Upload or manage electricity bills' : 'View uploaded electricity bills'}</a>.
        </Empty>
      ) : active.content_type === 'application/pdf' ? (
        <iframe
          key={active.id}
          className="ecv-billview__frame"
          src={`${fileUrl}#view=FitH`}
          title={`${plantName}${mLabel ? ` ${mLabel}` : ''} DISCOM bill`}
        />
      ) : (
        <div className="ecv-billview__imgwrap">
          <img
            key={active.id}
            className="ecv-billview__img"
            src={fileUrl}
            alt={`${plantName}${mLabel ? ` ${mLabel}` : ''} DISCOM bill`}
          />
        </div>
      )}
    </Card>
  );
}

const AUDIT_ORDER = { mismatch: 0, match: 1, unchecked: 2 } as const;
const AUDIT_TEXT = { mismatch: 'Does not match', match: 'Matches', unchecked: 'Not checked' } as const;

/**
 * The audit, kept short: the figures that don't match show at once; the full list of checked figures and the
 * unchecked ones sit behind toggles, so the bill stays in view.
 */
function AuditPanel({ audit }: { audit: AuditRow[] }) {
  const s = auditSummary(audit);
  const fmt = (r: AuditRow, v: number | null) => (v == null ? '—' : r.unit === 'rate' ? v.toFixed(2) : inr(v, r.unit === 'kvah' ? 3 : 2));
  const sorted = [...audit].sort((a, b) => AUDIT_ORDER[a.status] - AUDIT_ORDER[b.status]);
  const checked = sorted.filter((r) => r.status !== 'unchecked');
  const mismatches = checked.filter((r) => r.status === 'mismatch');
  const unchecked = sorted.filter((r) => r.status === 'unchecked');
  const table = (rows: AuditRow[]) => (
    <div className="ecv-table-wrap ecv-audit__scroll">
      <table className="ecv-table ecv-table--compact ecv-audit__table">
        <thead><tr><th>Figure</th><th className="num">Printed</th><th className="num">App</th><th>Result</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className={`ecv-audit__row ecv-audit__row--${r.status}`} title={r.note}>
              <td className="ecv-audit__figure">
                <span>{r.label}</span>
                {r.status === 'mismatch' ? <small>{r.note}</small> : null}
              </td>
              <td className="num ecv-audit__num">{fmt(r, r.printed)}</td>
              <td className="num ecv-audit__num">{fmt(r, r.app)}</td>
              <td><span className={`ecv-audit__res ecv-audit__res--${r.status}`}>{AUDIT_TEXT[r.status]}</span></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
  return (
    <div className="ecv-audit">
      <p className="ecv-audit__sum">
        <b>{s.checked}</b> figures checked against the app: <b>{s.matched}</b> match{s.mismatched ? <>, <b className="ecv-audit__bad">{s.mismatched} do not</b></> : null}.
        Marks on the bill: green matches, red doesn’t match.
      </p>
      {mismatches.length ? table(mismatches) : <p className="ecv-audit__ok">Every checked figure matches the app.</p>}
      <details className="ecv-audit__more">
        <summary>All {checked.length} checked figures</summary>
        {table(checked)}
      </details>
      {unchecked.length ? (
        <details className="ecv-audit__more">
          <summary>{unchecked.length} figures not checked</summary>
          <ul>{unchecked.map((r) => <li key={r.key}><b>{r.label}</b>: {r.note}</li>)}</ul>
        </details>
      ) : null}
    </div>
  );
}
