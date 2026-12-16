'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';

const MAX = 4 * 1024 * 1024;
const ACCEPT = 'application/pdf,.pdf,image/jpeg,.jpg,.jpeg,image/png,.png';
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLabel = (m: string) => `${MON[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;

type Result = { tone: 'ok' | 'warn' | 'bad'; text: string } | null;

/** Admin upload of a plant's electricity bill: the month it is for, and the file (PDF, JPEG or PNG, up to 4 MB).
 *  A month can hold several files (the bill, a bundle, an annexure): each upload adds one. */
export function BillUpload({ plantId, plantName, defaultMonth, maxMonth, filesByMonth }: {
  plantId: number; plantName: string; defaultMonth: string; maxMonth: string; filesByMonth: Record<string, number>;
}) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [month, setMonth] = useState(defaultMonth);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const [result, setResult] = useState<Result>(null);

  const pick = (files: FileList | null) => {
    const f = files?.[0];
    if (!f) return;
    setResult(null);
    if (!/\.(pdf|jpe?g|png)$/i.test(f.name) && !/^(application\/pdf|image\/(jpeg|png))$/.test(f.type)) {
      setFile(null); setResult({ tone: 'bad', text: 'Upload the bill as a PDF, JPEG or PNG.' }); return;
    }
    if (f.size > MAX) { setFile(null); setResult({ tone: 'bad', text: `${f.name} is too large (max 4 MB).` }); return; }
    setFile(f);
  };

  const have = filesByMonth[month] ?? 0;

  async function upload() {
    if (!file || !month) return;
    setBusy(true); setResult(null);
    const fd = new FormData();
    fd.set('plant', String(plantId)); fd.set('month', month); fd.set('file', file);
    try {
      const res = await fetch('/api/electricity-bills', { method: 'POST', body: fd });
      const body = await res.json().catch(() => ({ ok: false, error: `Server error (${res.status}).` }));
      if (body.ok) {
        setResult({ tone: 'ok', text: body.seq > 1
          ? `Added file ${body.seq} to ${plantName}’s ${monthLabel(month)} bill.` : `Uploaded the ${monthLabel(month)} bill for ${plantName}.`
          + (body.message ? ` ${body.message}` : '') });
        setFile(null);
        router.refresh();
      } else setResult({ tone: body.exists ? 'warn' : 'bad', text: body.error ?? 'Upload failed.' });
    } catch {
      setResult({ tone: 'bad', text: 'Network error. Try again.' });
    }
    setBusy(false);
  }

  return (
    <div className="ecv-up ecv-billup">
      <div className="ecv-billup__row">
        <label className="ecv-billup__month">Bill month
          <input type="month" className="eg-input" value={month} max={maxMonth} min="2015-01" required disabled={busy}
            onChange={(e) => { setMonth(e.target.value); setResult(null); }} />
        </label>
        <div
          className={`ecv-up__drop ecv-billup__drop${over ? ' is-over' : ''}`}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); if (!busy) pick(e.dataTransfer.files); }}
        >
          {file
            ? <p><b className="ecv-billup__file" title={file.name}>{file.name}</b> <small>{Math.max(1, Math.round(file.size / 1024))} KB</small>{' '}
                <button type="button" className="eg-btn eg-btn--sm eg-btn--ghost" disabled={busy} onClick={() => input.current?.click()}>change</button></p>
            : <p><b>Drop the bill here</b> or{' '}
                <button type="button" className="eg-btn eg-btn--sm eg-btn--ghost" disabled={busy} onClick={() => input.current?.click()}>choose a file</button></p>}
          <small>For <b>{plantName}</b> · PDF, JPEG or PNG, up to 4 MB</small>
          <input ref={input} type="file" accept={ACCEPT} hidden onChange={(e) => { pick(e.target.files); e.target.value = ''; }} />
        </div>
      </div>
      <div className="ecv-up__opts">
        <button type="button" className="eg-btn eg-btn--sm eg-btn--primary" disabled={busy || !file || !month} onClick={upload}>
          {busy ? 'Uploading…' : have ? 'Add to this month' : 'Upload bill'}
        </button>
        {have && month ? <span className="eg-muted ecv-billup__have">{monthLabel(month)} has {have} file{have === 1 ? '' : 's'} already; this one is added alongside.</span> : null}
        {result ? <span className={`ecv-billup__msg ecv-billup__msg--${result.tone}`} role="status">{result.text}</span> : null}
      </div>
    </div>
  );
}

/** Admin: delete one bill (the record and the file), after a confirm. */
export function DeleteBill({ id, label }: { id: number; label: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button type="button" className="ecv-sheet ecv-billdel" disabled={busy} aria-label={`Delete ${label}`} title="Delete"
      onClick={async () => {
        if (!window.confirm(`Delete ${label}? The file is removed from the bill server and can’t be recovered.`)) return;
        setBusy(true);
        const res = await fetch(`/api/electricity-bills?id=${id}`, { method: 'DELETE' }).catch(() => null);
        const body = await res?.json().catch(() => null);
        if (!body?.ok) window.alert(body?.error ?? 'Delete failed. Try again.');
        setBusy(false);
        router.refresh();
      }}>
      {busy ? '…' : 'Delete'}
    </button>
  );
}
