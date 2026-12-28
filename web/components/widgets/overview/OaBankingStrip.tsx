import { Chip } from '@/components/ui/Chip';
import { monthLabel } from '@/lib/bill-month';
import { inr } from '@/lib/format';
import type { OaBanking } from '@/lib/oa-banking';

const EPS = 0.5;

/**
 * One line under the buckets: the solar banked in from the month before (its surplus × 92%), how much of it was used and
 * how much lapsed; then this month's surplus solar and what it banks into the next month. Nothing for a plant without
 * solar.
 */
export function OaBankingStrip({ banking, month, partial, projected, unit }: {
  banking: OaBanking | null | undefined;
  /** the consumption month shown, 'YYYY-MM' */
  month: string;
  /** the month is still running (what it banks out is so far) */
  partial: boolean;
  /** the step is projected (next month, or past today) */
  projected: boolean;
  unit: 'MWh' | 'MVAh';
}) {
  if (!banking) return null;
  const v = (kwh: number) => <b>{inr(kwh / 1000, 2)} {unit}</b>;
  const [y, m] = month.split('-').map(Number) as [number, number];
  const nextLabel = monthLabel(m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`);
  const fromLabel = banking.fromMonth ? monthLabel(banking.fromMonth) : null;
  const hasIn = banking.inKwh > EPS;
  const hasOut = banking.outKnown && banking.surplusOutKwh > EPS;
  if (banking.known && banking.outKnown && !hasIn && !hasOut) {
    return <p className="ecv-ov-bank"><span className="ecv-ov-bank__k"><i className="eg-swatch ecv-ov-sw--bank" />Solar banking</span>
      <span>No surplus solar banked in{fromLabel ? ` from ${fromLabel}` : ''}, and none to bank into {nextLabel}.</span></p>;
  }
  return (
    <p className="ecv-ov-bank">
      <span className="ecv-ov-bank__k"><i className="eg-swatch ecv-ov-sw--bank" />Solar banking</span>
      {!banking.known ? (
        <span>Banked in from {fromLabel ?? 'last month'}: <Chip tone="warning">Not known</Chip> its meter is short, so its surplus solar can’t be told from missing meter data</span>
      ) : hasIn ? (
        <span>Banked in from {fromLabel}: {v(banking.surplusInKwh)} surplus × 92% = {v(banking.inKwh)} · used {v(banking.usedKwh)} ·
          {' '}{partial || projected ? 'not used yet' : 'lapsed'} {v(banking.lapsedKwh)}
          {banking.inProvisional ? <> <Chip tone="warning">Projected</Chip></> : null}
          {banking.unknownIn ? <> <Chip tone="warning" title="Their meter was short the month before, so their surplus isn't known">{banking.unknownIn} plant{banking.unknownIn === 1 ? '' : 's'} not known</Chip></> : null}</span>
      ) : (
        <span>Nothing banked in{fromLabel ? ` from ${fromLabel}` : ''}</span>
      )}
      {!banking.outKnown ? (
        <span>To bank into {nextLabel}: <Chip tone="warning">Not known</Chip> this month’s meter is short, so its surplus solar can’t be told from missing meter data</span>
      ) : hasOut ? (
        <span>{partial || projected ? 'To bank so far' : 'Banked'} into {nextLabel}: {v(banking.surplusOutKwh)} solar left × 92% = {v(banking.outKwh)}
          {partial || projected ? <> <Chip tone="warning">{projected ? 'Projected' : 'Provisional'}</Chip></> : null}
          {banking.unknownOut ? <> <Chip tone="warning" title="Their meter is short this month, so their surplus isn't known">{banking.unknownOut} plant{banking.unknownOut === 1 ? '' : 's'} not known</Chip></> : null}</span>
      ) : (
        <span>No surplus solar to bank into {nextLabel}{partial || projected ? ' so far' : ''}</span>
      )}
    </p>
  );
}
