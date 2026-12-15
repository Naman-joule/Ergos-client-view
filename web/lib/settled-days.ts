// A bill month's settlement shared out to its days, for date-range views and exports. No I/O here.
//
// The bill settles a whole month per ToD window (lib/oa-buckets.ts windowSettlement): the OA month's settled IEX and solar
// against the consumption month's metered demand, IEX first. Days get:
//   consumption       the day's metered kWh
//   IEX, solar        each UPSLDC period's settled units ÷ the days in the month (spread evenly)
//   grid, excess      the slot's month netting (settleAgainst), shared over the days by each day's shortfall
//                     (demand beyond its share of settled units) and surplus (settled beyond demand)
// so a whole month's days add up to the bill exactly. In a month still running, the netting covers the days so far,
// with the settled units pro-rated to them (provisional).
import { settleAgainst } from './settled.ts';

export interface SettledPeriodIn { blocks: number[]; slot: string | null; iexKwh: number; solarKwh: number }

export interface SettledDay {
  date: string;
  /** null: no meter reading that day */
  consumptionKwh: number | null;
  /** null: no UPSLDC account for the OA month (nothing settled yet) */
  iexKwh: number | null; solarKwh: number | null;
  gridKwh: number | null; excessIexKwh: number | null; excessSolarKwh: number | null;
}

/**
 * One bill month's days, in date order.
 * `meter`: date → kWh per block (index 0 = block 1); dates without readings are left out.
 * `periods`: the OA month's settlement periods (todSettlement's), or null with no UPSLDC account.
 * `throughDay`: the month's last date to settle ('YYYY-MM-DD'): its last day, or for a month still running the last
 *   day with readings. Days after it are not returned.
 * `windows`: the bill's ToD windows (windowSettlement's slots), whose hours the consumption is taken over; without
 *   them, the hours of the periods in each slot.
 */
export function settleDays({ month, meter, periods, throughDay, windows }: {
  month: string; meter: Map<string, number[]>; periods: SettledPeriodIn[] | null; throughDay: string | null;
  windows?: { slot: string; blocks?: number[] }[];
}): SettledDay[] {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const dates: string[] = [];
  for (let d = 1; d <= daysInMonth; d++) {
    const date = `${month}-${String(d).padStart(2, '0')}`;
    if (throughDay && date > throughDay) break;
    dates.push(date);
  }
  if (!throughDay) dates.length = 0;
  const consumption = (date: string) => { const b = meter.get(date); return b ? b.reduce((a, v) => a + v, 0) : null; };
  if (!periods) {
    return dates.map((date) => ({ date, consumptionKwh: consumption(date), iexKwh: null, solarKwh: null, gridKwh: null, excessIexKwh: null, excessSolarKwh: null }));
  }

  // slots as the bill groups them: each period under its slot or window; blocks in none settle nothing
  const slotOf = new Array<string>(96).fill('unsettled');
  const perDay = new Map<string, { iex: number; solar: number }>();
  for (const p of periods) {
    const k = p.slot ?? 'other';
    if (!windows) for (const b of p.blocks) if (b >= 1 && b <= 96) slotOf[b - 1] = k;
    const s = perDay.get(k) ?? { iex: 0, solar: 0 };
    s.iex += p.iexKwh / daysInMonth; s.solar += p.solarKwh / daysInMonth;
    perDay.set(k, s);
  }
  for (const w of windows ?? []) for (const b of w.blocks ?? []) if (b >= 1 && b <= 96) slotOf[b - 1] = w.slot;
  const slots = [...new Set([...perDay.keys(), ...slotOf])];

  // each day's demand per slot
  const demand = dates.map((date) => {
    const b = meter.get(date);
    const out = new Map<string, number>(slots.map((k) => [k, 0]));
    if (b) for (let i = 0; i < 96; i++) out.set(slotOf[i]!, out.get(slotOf[i]!)! + (b[i] ?? 0));
    return out;
  });

  const grid = dates.map(() => 0), exIex = dates.map(() => 0), exSolar = dates.map(() => 0);
  for (const k of slots) {
    const s = perDay.get(k) ?? { iex: 0, solar: 0 };
    const settledDay = s.iex + s.solar;
    const dem = demand.map((d) => d.get(k)!);
    const n = settleAgainst(s.iex * dates.length, s.solar * dates.length, dem.reduce((a, v) => a + v, 0));
    const short = dem.map((v) => Math.max(0, v - settledDay)), over = dem.map((v) => Math.max(0, settledDay - v));
    const shortSum = short.reduce((a, v) => a + v, 0), overSum = over.reduce((a, v) => a + v, 0);
    dates.forEach((_, i) => {
      if (shortSum > 0) grid[i]! += n.gridKwh * short[i]! / shortSum;
      if (overSum > 0) { exIex[i]! += n.excessIexKwh * over[i]! / overSum; exSolar[i]! += n.excessSolarKwh * over[i]! / overSum; }
    });
  }
  const iexDay = [...perDay.values()].reduce((a, s) => a + s.iex, 0);
  const solarDay = [...perDay.values()].reduce((a, s) => a + s.solar, 0);
  return dates.map((date, i) => ({
    date, consumptionKwh: consumption(date), iexKwh: iexDay, solarKwh: solarDay,
    gridKwh: grid[i]!, excessIexKwh: exIex[i]!, excessSolarKwh: exSolar[i]!,
  }));
}
