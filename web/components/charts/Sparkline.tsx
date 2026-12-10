'use client';
import type { SeriesKey } from '@/lib/ui/ergos';
import { useErgosDraw } from './useErgos';

export function Sparkline({ values, series, label, className, height = 40 }: {
  values: number[]; series: SeriesKey; label: string; className?: string;
  /** px; the compact KPI row uses 26 */
  height?: number;
}) {
  const ref = useErgosDraw((E, host) => { E.sparkline(host, values, { series, label, height }); }, JSON.stringify([values, series, height]));
  return <div ref={ref} className={className} data-series={series} />;
}
