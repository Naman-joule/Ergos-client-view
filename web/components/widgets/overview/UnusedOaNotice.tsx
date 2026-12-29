import { Notice } from '@/components/ui/Empty';
import type { OaAlert } from '@/lib/oa-alert';

const MON3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayMon = (d: string) => `${Number(d.slice(8, 10))} ${MON3[Number(d.slice(5, 7)) - 1]}`;
const mwh = (kwh: number, digits = 2) => `${(kwh / 1000).toLocaleString('en-IN', { minimumFractionDigits: digits, maximumFractionDigits: digits })} MWh`;
const and = (parts: string[]) => parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;

/** The running month's warning: OA a ToD window is estimated to still hold when the month closes at the present pace,
 *  and the extra production (consumption) a day in that window that would use it (lib/oa-alert.ts). In the group view
 *  each window names the plants holding it. */
export function UnusedOaNotice({ alert, nextMonth }: { alert: OaAlert; nextMonth: string }) {
  const days = alert.daysLeft === 0 ? 'today' : alert.daysLeft === 1 ? 'tomorrow' : `a day for the next ${alert.daysLeft} days`;
  return (
    <Notice>
      <p><strong>OA power may go unused by {dayMon(alert.monthEnd)}.</strong> At the present pace, some of this month’s OA is
        estimated to still be in its ToD window when the month ends.
        {alert.lapseKwh > 0 ? <> {mwh(alert.lapseKwh)} of IEX{alert.windows.some((w) => w.bankKwh > 0) ? ' and banked solar' : ''} lapses.</> : null}
        {alert.solarKwh > 0 ? <> <span className="ecv-ov-alert-bank">{mwh(alert.solarKwh)} of solar is banked into {nextMonth} at an 8% loss ({mwh(alert.bankOutKwh)}), and lapses if {nextMonth} can’t use it.</span></> : null}
      </p>
      <p><strong>Please increase production in {and(alert.windows.map((w) => w.label))}:</strong></p>
      <ul className="ecv-ov-alert">
        {alert.windows.map((w) => (
          <li key={w.label}>
            <strong>{w.label}</strong>{w.name ? ` (${w.name})` : ''}: about {mwh(w.perDayKwh, 1)} more {days} · {and([
              w.iexKwh >= 1 ? `${mwh(w.iexKwh)} IEX` : '', w.bankKwh >= 1 ? `${mwh(w.bankKwh)} banked solar` : '',
              w.solarKwh >= 1 ? `${mwh(w.solarKwh)} solar` : ''].filter(Boolean))} left
            {w.plants?.length
              ? <> · {and(w.plants.map((p) => `${p.name} ${mwh(p.perDayKwh, 1)}`))}{alert.daysLeft > 1 ? ' a day' : ''}</> : null}
          </li>
        ))}
      </ul>
    </Notice>
  );
}
