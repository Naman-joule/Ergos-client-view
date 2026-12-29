// The Overview's month-end warning: OA power a ToD window will still hold when the month closes, at the present pace.
// Pure, so the node:test suite can load it.
//
// Taken from the month-end step of the Overview's timeline (oaSeriesStep 'day=<month end>': metered to today, then
// projected at the daily average, with the cap, the IEX credited across windows and solar kept in its own window). In a
// window, IEX left and banked solar left lapse when the month ends; solar left is banked into the same window next
// month × (1 − 8%), and lapses if that month can't use it. OA over the cap (the OA month's consumption) is left out: it
// lapses whatever the plant consumes now.

import { BANKING_LOSS } from './oa-buckets.ts';
import type { OaBucketsData } from './queries/settlement.ts';

/** A window holding less than this at the month's end is left out (kWh): rounding, not power at risk. */
export const ALERT_MIN_KWH = 1000;

export interface OaAlertWindow {
  label: string; name: string | null;
  /** at the month's end: IEX left (lapses), banked solar left (lapses), solar left (banked × 0.92) */
  iexKwh: number; bankKwh: number; solarKwh: number;
  /** all of it, and the extra consumption a day it takes to use it over the days left (all of it on the last day) */
  atRiskKwh: number; perDayKwh: number;
  /** the group view: the plants holding it, most first */
  plants?: { name: string; atRiskKwh: number; perDayKwh: number }[];
}

export interface OaAlert {
  /** the month's last day, 'YYYY-MM-DD', and the days after today (0: today is the last) */
  monthEnd: string; daysLeft: number;
  windows: OaAlertWindow[];
  /** lapsing at the month's end (IEX and banked solar), solar to bank, and what reaches next month after the 8% loss */
  lapseKwh: number; solarKwh: number; bankOutKwh: number;
}

const dayOf = (d: string) => Number(d.slice(8, 10));

/**
 * The warning for `end` (the month-end step) as of `today`, or null: for a month that isn't the one running, without
 * meter data to project the days left from, or when no window holds 1 MWh or more. Shown on any day of the month.
 */
export function unusedOaAlert(end: OaBucketsData | null, today: string, monthEnd: string): OaAlert | null {
  if (!end || end.source !== 'meter' || today.slice(0, 7) !== monthEnd.slice(0, 7) || today > monthEnd) return null;
  const daysLeft = dayOf(monthEnd) - dayOf(today);
  // days still to come are projected from the meter: without it, the month end isn't known
  if (daysLeft > 0 && !end.projected) return null;
  const windows = end.buckets
    .filter((b) => b.tod !== 0)
    .map((b) => {
      const atRisk = b.iexLeftKwh + b.bankLeftKwh + b.solarLeftKwh;
      return { label: b.label, name: b.name, iexKwh: b.iexLeftKwh, bankKwh: b.bankLeftKwh, solarKwh: b.solarLeftKwh,
        atRiskKwh: atRisk, perDayKwh: atRisk / Math.max(1, daysLeft) };
    })
    .filter((w) => w.atRiskKwh >= ALERT_MIN_KWH);
  if (!windows.length) return null;
  const sum = (k: 'iexKwh' | 'bankKwh' | 'solarKwh') => windows.reduce((a, w) => a + w[k], 0);
  const solar = sum('solarKwh');
  return { monthEnd, daysLeft, windows, lapseKwh: sum('iexKwh') + sum('bankKwh'), solarKwh: solar, bankOutKwh: solar * (1 - BANKING_LOSS) };
}

/**
 * The group's warning: each plant's (unusedOaAlert) added up window by window, with the plants holding it. A plant's
 * unused OA never covers another plant's consumption, so each window lists the plants that need to consume more.
 */
export function groupOaAlert(parts: { name: string; alert: OaAlert | null }[]): OaAlert | null {
  const have = parts.filter((p): p is { name: string; alert: OaAlert } => !!p.alert);
  if (!have.length) return null;
  const first = have[0]!.alert;
  const byLabel = new Map<string, OaAlertWindow & { plants: NonNullable<OaAlertWindow['plants']> }>();
  for (const { name, alert } of have) {
    for (const w of alert.windows) {
      const g = byLabel.get(w.label) ?? { label: w.label, name: w.name, iexKwh: 0, bankKwh: 0, solarKwh: 0, atRiskKwh: 0, perDayKwh: 0, plants: [] };
      g.iexKwh += w.iexKwh; g.bankKwh += w.bankKwh; g.solarKwh += w.solarKwh; g.atRiskKwh += w.atRiskKwh; g.perDayKwh += w.perDayKwh;
      g.plants.push({ name, atRiskKwh: w.atRiskKwh, perDayKwh: w.perDayKwh });
      byLabel.set(w.label, g);
    }
  }
  // in the day's order from 05:00, as the buckets are drawn
  const from5 = (label: string) => (Number(label.slice(0, 2)) + 19) % 24;
  const windows = [...byLabel.values()].sort((a, b) => from5(a.label) - from5(b.label))
    .map((w) => ({ ...w, plants: w.plants.sort((a, b) => b.atRiskKwh - a.atRiskKwh) }));
  const sum = (k: 'lapseKwh' | 'solarKwh' | 'bankOutKwh') => have.reduce((a, p) => a + p.alert[k], 0);
  return { monthEnd: first.monthEnd, daysLeft: first.daysLeft, windows, lapseKwh: sum('lapseKwh'), solarKwh: sum('solarKwh'), bankOutKwh: sum('bankOutKwh') };
}
