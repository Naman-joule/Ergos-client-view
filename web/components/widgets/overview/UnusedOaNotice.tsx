'use client';

import { InfoTip } from '@/components/ui/InfoTip';
import type { OaAlert } from '@/lib/oa-alert';
import { and, estimateSentence, headline, lapseSentence, mwh, solarSentence, windowLine } from '@/lib/oa-alert-text';

/** The running month's warning, behind a small red "Disclaimer" button: the text shows on hover, on focus or on click.
 *  OA a ToD window is estimated to still hold when the month closes at the present pace, and the extra production (consumption)
 *  a day in that window that would use it (lib/oa-alert.ts). In the group view each window names the plants holding it. */
export function UnusedOaNotice({ alert, nextMonth }: { alert: OaAlert; nextMonth: string }) {
  const thisMonth = alert.monthEnd.slice(0, 7);
  const lapse = lapseSentence(alert);
  const solar = solarSentence(alert, thisMonth, nextMonth);

  return (
    <div className="ecv-oa-disclaimer">
      <InfoTip label="Disclaimer" text="Disclaimer" tone="alert">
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
      </InfoTip>
    </div>
  );
}
