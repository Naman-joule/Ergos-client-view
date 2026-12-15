// The 15-minute rows of one bill, for the Overview's 15-minute download. Nothing is settled here: the bill settles whole
// ToD windows over a month (lib/oa-buckets.ts windowSettlement), never single blocks. No I/O here.
import { addMonths } from './bill-month.ts';

/** 'YYYY-MM-DD' → kWh per block (index 0 = block 1), null where there is no reading */
export type BlockDays = Map<string, (number | null)[]>;

export interface BlockRow {
  block: number;
  /** the ToD window the block is in, e.g. "05:00–11:00", and its name */
  window: string | null; tod: string | null;
  /** null past the end of a shorter month */
  oaDate: string | null; iexKwh: number | null; solarKwh: number | null;
  consumptionDate: string | null; consumptionKwh: number | null;
}

const daysIn = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
};

/**
 * Day 1 block 1 to the longer month's last block: the OA month's (bill − 1) IEX and solar beside the consumption
 * month's metered kWh, matched by day of the month only so both fit on one row. A block with no trade is 0 kWh of
 * IEX; a block with no meter reading is null, not 0. Consumption dates after `today` are left out.
 */
export function blockRows({ bill, iex, solar, meter, windows, today }: {
  bill: string; iex: BlockDays; solar: BlockDays; meter: BlockDays;
  windows: { slot: string; name?: string | null; blocks?: number[] }[]; today: string;
}): BlockRow[] {
  const oa = addMonths(bill, -1);
  const oaDays = daysIn(oa), billDays = daysIn(bill);
  const windowOf = new Map(windows.flatMap((w) => (w.blocks ?? []).map((b) => [b, w] as const)));
  const out: BlockRow[] = [];
  for (let d = 1; d <= Math.max(oaDays, billDays); d++) {
    const dd = String(d).padStart(2, '0');
    const oaDate = d <= oaDays && `${oa}-${dd}` <= today ? `${oa}-${dd}` : null;
    const useDate = d <= billDays && `${bill}-${dd}` <= today ? `${bill}-${dd}` : null;
    if (!oaDate && !useDate) continue;
    for (let i = 0; i < 96; i++) {
      const w = windowOf.get(i + 1);
      out.push({
        block: i + 1, window: w?.slot ?? null, tod: w?.name ?? null,
        oaDate, iexKwh: oaDate ? iex.get(oaDate)?.[i] ?? 0 : null, solarKwh: oaDate ? solar.get(oaDate)?.[i] ?? null : null,
        consumptionDate: useDate, consumptionKwh: useDate ? meter.get(useDate)?.[i] ?? null : null,
      });
    }
  }
  return out;
}
