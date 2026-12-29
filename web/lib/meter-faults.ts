// Plant meters known to read wrong from a date (the ergOS meter feed), until the source is fixed and resynced. For a
// finished month from that date on, the Overview takes the month from the plant's read DISCOM OA bill instead of the
// meter: the plant's tiles, and its part of the group Overview. Pure, so the node:test suite can load it.

export interface MeterFault { from: string; note: string }

export const METER_FAULTS: Record<number, MeterFault> = {
  // A65: from 26 Oct 2026 the meter reads about 58% of the bill's consumption (it was 90–95% before), every block present
  7: { from: '2026-10-26', note: 'The plant meter reads about 40% low from 26 Oct 2026' },
};

const monthEnd = (ym: string) => {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

/** The meter fault that covers any day of `month` ('YYYY-MM') for the plant, or null. */
export function meterFault(plantId: number, month: string): MeterFault | null {
  const f = METER_FAULTS[plantId];
  return f && monthEnd(month) >= f.from ? f : null;
}
