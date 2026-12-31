'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { InfoTip } from '@/components/ui/InfoTip';
import type { OaAlert } from '@/lib/oa-alert';
import { OA_DISCLAIMER_SLOT, and, estimateSentence, headline, lapseSentence, mwh, solarSentence, windowLine } from '@/lib/oa-alert-text';

/** The running month's warning, as a disclaimer icon in the green card's top-right corner. Click it to read the warning;
 *  it doesn't open on hover. It is drawn into the card's slot, so it sits with the savings, not in the bucket chart.
 *  OA a ToD window is estimated to still hold when the month closes at the present pace, and the extra production (consumption)
 *  a day in that window that would use it (lib/oa-alert.ts). In the group view each window names the plants holding it. */
export function UnusedOaNotice({ alert, nextMonth }: { alert: OaAlert; nextMonth: string }) {
  const thisMonth = alert.monthEnd.slice(0, 7);
  const lapse = lapseSentence(alert);
  const solar = solarSentence(alert, thisMonth, nextMonth);

  // the slot is in the server-rendered card, so it's there once the page has mounted
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => setSlot(document.getElementById(OA_DISCLAIMER_SLOT)), []);
  if (!slot) return null;

  return createPortal(
    <InfoTip label="Disclaimer" tone="alert" clickOnly>
      <p><strong>{headline(alert)}</strong></p>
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
    </InfoTip>,
    slot,
  );
}
