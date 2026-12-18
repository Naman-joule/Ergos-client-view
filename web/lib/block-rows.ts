// The 15-minute lines of the Consumption and settlement download: each block's consumption, IEX and solar at the same
// time, and grid = consumption − IEX − solar for that block. This is the physical picture of the block; the bill
// settles whole ToD windows over a month (lib/oa-buckets.ts windowSettlement), never single blocks. No I/O here.

/** 'YYYY-MM-DD' → kWh per block (index 0 = block 1), null where there is no reading */
export type BlockDays = Map<string, (number | null)[]>;

export interface BlockLine {
  date: string; block: number;
  /** the block's ToD name from the bill's windows (Peak, Normal, Off-peak), null when none is known */
  tod: string | null;
  /** null: no meter reading */
  demandKwh: number | null;
  /** bought at IEX for the block; 0 when nothing was bought */
  iexKwh: number;
  /** the plant's share of each of its solar sources, in the order given; null: no reading */
  solarKwh: (number | null)[];
  /** consumption − IEX − solar; null when consumption or any of the plant's solar has no reading. Below 0: IEX and
   *  solar were more than the plant used in that block */
  gridKwh: number | null;
}

const nextDay = (ymd: string) => new Date(Date.parse(`${ymd}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** Every block from `from` to `to` (YYYY-MM-DD), stopping at `until` (the block now running, so nothing in the future). */
export function blockLines({ from, to, meter, iex, solar, todOf, until }: {
  from: string; to: string; meter: BlockDays; iex: BlockDays;
  /** one per solar source the plant takes from, already times the plant's share */
  solar: BlockDays[];
  todOf: (date: string, block: number) => string | null;
  until: { date: string; block: number };
}): BlockLine[] {
  const out: BlockLine[] = [];
  for (let d = from; d <= to && d <= until.date; d = nextDay(d)) {
    const last = d === until.date ? until.block : 96;
    const m = meter.get(d), x = iex.get(d), s = solar.map((src) => src.get(d));
    for (let b = 1; b <= last; b++) {
      const demandKwh = m?.[b - 1] ?? null;
      const iexKwh = x?.[b - 1] ?? 0;
      const solarKwh = s.map((day) => day?.[b - 1] ?? null);
      const gridKwh = demandKwh == null || solarKwh.some((v) => v == null) ? null
        : demandKwh - iexKwh - solarKwh.reduce<number>((a, v) => a + (v ?? 0), 0);
      out.push({ date: d, block: b, tod: todOf(d, b), demandKwh, iexKwh, solarKwh, gridKwh });
    }
  }
  return out;
}
