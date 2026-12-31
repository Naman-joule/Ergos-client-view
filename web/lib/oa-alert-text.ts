// The month-end OA warning's wording, shared by the Overview pop-up and the month-end email. Pure, so the node:test
// suite can load it. Solar is only projected to be banked: it is banked when the month closes, not before.

import { BANKING_LOSS } from './oa-buckets.ts';
import type { OaAlert } from './oa-alert.ts';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MON3 = MONTHS.map((m) => m.slice(0, 3));

/** 'YYYY-MM-DD' as '31 Dec' */
export const dayMon = (d: string) => `${Number(d.slice(8, 10))} ${MON3[Number(d.slice(5, 7)) - 1]}`;
/** 'YYYY-MM' as 'December' */
export const monthName = (ym: string) => MONTHS[Number(ym.slice(5, 7)) - 1] ?? ym;
export const mwh = (kwh: number, digits = 2) =>
  `${(kwh / 1000).toLocaleString('en-IN', { minimumFractionDigits: digits, maximumFractionDigits: digits })} MWh`;
export const and = (parts: string[]) => parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;

/** 'Please increase production in 11:00–17:00' and the rest of the window list: 'a day for the next 3 days' etc. */
export function daysPhrase(daysLeft: number): string {
  return daysLeft === 0 ? 'today' : daysLeft === 1 ? 'tomorrow' : `a day for the next ${daysLeft} days`;
}

/** The headline: 'OA power may go unused by 31 Dec' */
export const headline = (alert: OaAlert) => `OA power may go unused by ${dayMon(alert.monthEnd)}.`;

/** The estimate sentence, before the figures. */
export const estimateSentence = () =>
  'At the present pace, some of this month’s OA is estimated to still be in its ToD window when the month ends.';

/** The IEX (and banked solar) lapse, when there is any. Projected: it lapses only if the month ends that way. */
export function lapseSentence(alert: OaAlert): string | null {
  if (alert.lapseKwh <= 0) return null;
  const banked = alert.windows.some((w) => w.bankKwh > 0) ? ' and banked solar' : '';
  return `${mwh(alert.lapseKwh)} of IEX${banked} is projected to lapse.`;
}

/**
 * The solar sentence. Not banked yet: it is projected to be banked into the next month when this one closes, at the
 * banking loss, and it lapses if the next month can't use it.
 */
export function solarSentence(alert: OaAlert, thisMonth: string, nextMonth: string): string | null {
  if (alert.solarKwh <= 0) return null;
  const loss = `${Math.round(BANKING_LOSS * 100)}%`;
  return `${mwh(alert.solarKwh)} of solar is projected to be banked into ${nextMonth} at an ${loss} loss (${mwh(alert.bankOutKwh)}) when ${monthName(thisMonth)} closes. It lapses if ${nextMonth} can’t use it.`;
}

/** One window's line: 'about 1.2 MWh more a day · 3.4 MWh IEX and 0.5 MWh solar left'. */
export function windowLine(w: { perDayKwh: number; iexKwh: number; bankKwh: number; solarKwh: number }, daysLeft: number): string {
  const left = and([
    w.iexKwh >= 1 ? `${mwh(w.iexKwh)} IEX` : '', w.bankKwh >= 1 ? `${mwh(w.bankKwh)} banked solar` : '',
    w.solarKwh >= 1 ? `${mwh(w.solarKwh)} solar` : '',
  ].filter(Boolean));
  return `about ${mwh(w.perDayKwh, 1)} more ${daysPhrase(daysLeft)} · ${left} left`;
}

/** The id of the slot in the green savings card's top-right corner (app/page.tsx, GroupOverview.tsx) that the disclaimer icon goes in. */
export const OA_DISCLAIMER_SLOT = 'oa-disclaimer-slot';
