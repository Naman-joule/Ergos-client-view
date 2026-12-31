'use client';

import { useEffect, useRef } from 'react';
import type { OaAlert } from '@/lib/oa-alert';
import { and, dayMon, estimateSentence, headline, lapseSentence, monthName, mwh, solarSentence, windowLine } from '@/lib/oa-alert-text';

/** The running month's warning, as a pop-up: it opens on every visit to the Overview. A button reopens it after it's closed.
 *  OA a ToD window is estimated to still hold when the month closes at the present pace, and the extra production (consumption)
 *  a day in that window that would use it (lib/oa-alert.ts). In the group view each window names the plants holding it. */
export function UnusedOaNotice({ alert, nextMonth }: { alert: OaAlert; nextMonth: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const thisMonth = alert.monthEnd.slice(0, 7);
  const lapse = lapseSentence(alert);
  const solar = solarSentence(alert, thisMonth, nextMonth);

  // open on mount: the page opens with the warning showing. A month change remounts this and opens it again.
  useEffect(() => {
    const el = ref.current;
    if (el && !el.open) el.showModal();
  }, []);

  return (
    <>
      <button type="button" className="eg-btn eg-btn--sm ecv-oa-alert-reopen" onClick={() => ref.current?.showModal()}>
        {headline(alert)} View warning
      </button>
      <dialog ref={ref} className="ecv-oa-alert-dialog" aria-labelledby="ecv-oa-alert-title">
        <div className="ecv-oa-alert-dialog__body">
          <h2 id="ecv-oa-alert-title" className="ecv-oa-alert-dialog__title">{headline(alert)}</h2>
          <p>{estimateSentence()}</p>
          {lapse ? <p>{lapse}</p> : null}
          {solar ? <p className="ecv-ov-alert-bank">{solar}</p> : null}
          <p><strong>Please increase production in {and(alert.windows.map((w) => w.label))}:</strong></p>
          <ul className="ecv-ov-alert">
            {alert.windows.map((w) => (
              <li key={w.label}>
                <strong>{w.label}</strong>{w.name ? ` (${w.name})` : ''}: {windowLine(w, alert.daysLeft)}
                {w.plants?.length
                  ? <> · {and(w.plants.map((p) => `${p.name} ${mwh(p.perDayKwh, 1)}`))}{alert.daysLeft > 1 ? ' a day' : ''}</> : null}
              </li>
            ))}
          </ul>
          <p className="eg-muted">Month ends {dayMon(alert.monthEnd)} ({monthName(thisMonth)}).</p>
        </div>
        <form method="dialog" className="ecv-oa-alert-dialog__actions">
          <button type="submit" className="eg-btn eg-btn--primary">Got it</button>
        </form>
      </dialog>
    </>
  );
}
