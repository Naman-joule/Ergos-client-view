'use client';

import { useRef, useState } from 'react';
import type { SkuFileCheck } from '@/lib/planning/sku-file';
import type { PlanInputs } from '@/lib/planning/types';
import { dLong, Dialog, FilePick, fmt, Lines, mLong, saveFile, sgn, upload, useOnce } from './parts';

/** The plant manager's Excel: checked first, and used only when someone says so. */
export function SkuFileDialog({ plant, label, month, span, version, inputs, onClose, onUsed }: {
  plant: number; label: string; month: string; span: string | null; version: number; inputs: PlanInputs; onClose: () => void; onUsed: () => void;
}) {
  const [file, setFile] = useState<File | null>(null), [check, setCheck] = useState<SkuFileCheck | null>(null), [err, setErr] = useState(''), [busy, setBusy] = useState(''), turn = useRef(0), once = useOnce();
  const pick = async (f: File | null) => {
    const me = ++turn.current;
    setFile(f); setCheck(null); setErr('');
    if (!f) return;
    setBusy('Checking…');
    try { const r = await upload<{ check: SkuFileCheck }>('sku-file', { plant: String(plant), month, file: f }); if (me === turn.current) setCheck(r.check); } catch (e) { if (me === turn.current) setErr((e as Error).message); }
    if (me === turn.current) setBusy('');
  };
  const use = () => once(async () => {
    setBusy('Saving…'); setErr('');
    try { await upload('sku-file', { plant: String(plant), month, file: file!, version: String(version), inputs: JSON.stringify(inputs) }); onUsed(); } catch (e) { setErr(`Not used: ${(e as Error).message}`); setBusy(''); }
  });
  const c = check;
  return (
    <Dialog title={`Production plan for ${label}, ${mLong(month)}`} onClose={onClose}>
      <p className="pl-note">Upload what the plant will make, to work out the consumption and the blocks to bid on IEX. Use the <button type="button" className="pl-link" onClick={() => saveFile(`sku-file?plant=${plant}&month=${month}`).catch((e: Error) => setErr(e.message))}>template</button>, or any Excel or CSV with a SKU code and <b>{span ? `the quantity still to be made from ${span} only, not the whole month` : 'a planned quantity for the whole month'}</b>. Nothing changes until you use the plan.</p>
      <FilePick onFile={pick} disabled={busy === 'Saving…'} />
      <div role="status" className="pl-result">
        {busy ? <p>{busy}</p> : null}{err ? <p className="pl-bad">{err}</p> : null}
        {c ? <>
          <p><b>{fmt(c.planT)} t across {fmt(c.skusPlanned)} SKUs</b>, against {fmt(c.usualT)} t usually {span ? 'in those days' : 'in a month'}{c.usualT && c.planT ? ` (${sgn((c.planT / c.usualT - 1) * 100)}%)` : ''}. {c.offDays ? `Days off: ${c.offDays.map(dLong).join(', ')}.` : c.errorCount ? '' : 'No days off in the file; the calendar stays as it is.'}</p>
          {c.errorCount ? <><h3 className="pl-h3">Fix in the file first</h3><Lines items={c.errors} bad />{c.errorCount > c.errors.length ? <p className="pl-note">And {c.errorCount - c.errors.length} more.</p> : null}</> : null}
          {c.warnings.length ? <><h3 className="pl-h3">Please check</h3><Lines items={c.warnings} /></> : null}
          {c.oddCount ? <><h3 className="pl-h3">Far from the usual quantity ({fmt(c.oddCount)})</h3><div className="ecv-table-wrap"><table className="ecv-table pl-table"><thead><tr><th>SKU</th><th className="num">Usual</th><th className="num">Planned</th><th className="num">Tonnes</th></tr></thead>
            <tbody>{c.odd.map((o) => <tr key={o.sku}><td>{o.name}<br /><span className="pl-note">{o.sku}</span></td><td className="num">{fmt(o.usual)}</td><td className="num">{fmt(o.planned)}</td><td className="num">{sgn(o.tonnes, 1)}</td></tr>)}</tbody></table></div></> : null}
        </> : null}
      </div>
      <div className="pl-row"><button type="button" className="eg-btn eg-btn--sm pl-end" onClick={onClose}>Cancel</button><button type="button" className="eg-btn eg-btn--sm eg-btn--primary" disabled={!c || c.errorCount > 0 || !!busy} onClick={use}>Use this plan</button></div>
    </Dialog>
  );
}
