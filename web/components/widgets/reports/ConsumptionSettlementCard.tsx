import { Suspense } from 'react';
import { MAX_RANGE_DAYS, dataRange, parsePlantIds } from '@/lib/queries/plant-days';
import { MAX_BLOCK_DAYS, billMonths, rangeDays } from '@/lib/queries/plant-tod';
import type { Scope } from '@/lib/queries/scope';
import { monthLabel } from '@/lib/bill-month';
import { href, type SP } from '@/lib/page-params';
import { PlantPicker } from '@/components/widgets/overview/PlantPicker';
import { PlantData, PlantDataLoading } from '@/app/PlantData';
import { Card } from '@/components/ui/Card';
import { Icon } from '@/components/ui/Icon';

/** Shared Consumption & settlement data card: plant/date filters, Excel export, and daily/plant settlement table. */
export function ConsumptionSettlementCard({
  userId,
  scope,
  clientId,
  plantId,
  sp,
  today,
  actionHref,
}: {
  userId: number;
  scope: Scope;
  clientId: number;
  plantId: number;
  sp: SP;
  today: string;
  actionHref: string;
}) {
  const asked = parsePlantIds(sp.dp).filter((id) => scope.plants.some((p) => p.plant_id === id));
  const dataPlants = asked.length ? asked : [plantId];
  const range = dataRange(sp.dfrom, sp.dto, today);
  const exportHref = href('/api/export/plant-data', { plants: dataPlants.join(','), from: range.from, to: range.to });
  const exportBills = billMonths(range.from, range.to);
  const plantDays = dataPlants.length * rangeDays(range.from, range.to);
  const blocksFit = plantDays <= MAX_BLOCK_DAYS;
  const exportSpan = exportBills.length === 1
    ? `the ${monthLabel(exportBills[0]!)} bill`
    : `the ${monthLabel(exportBills[0]!)} to ${monthLabel(exportBills[exportBills.length - 1]!)} bills`;
  const pickerPlants = scope.plants.map((p) => ({
    id: p.plant_id,
    name: p.name ?? `Plant ${p.plant_id}`,
    clientId: p.client_id!,
    client: scope.clients.find((c) => c.client_id === p.client_id)?.name ?? '',
  }));

  return (
    <Card
      title="Consumption and settlement data"
      sub="Pick plants and dates. Consumption is metered; IEX and solar are the OA month’s settled units spread evenly over the bill month’s days; grid after settlement and excess are the netting in the bill’s ToD windows shared over the days, so whole months add up to the bill."
    >
      <form className="ecv-pd__filters" method="get" action={actionHref}>
        <input type="hidden" name="client" value={clientId} />
        <input type="hidden" name="plant" value={plantId} />
        <div className="ecv-pd__field"><span>Plants</span><PlantPicker plants={pickerPlants} selected={dataPlants} /></div>
        <label className="ecv-pd__field"><span>From</span>
          <input type="date" className="eg-input" name="dfrom" defaultValue={range.from} max={today} required /></label>
        <label className="ecv-pd__field"><span>To</span>
          <input type="date" className="eg-input" name="dto" defaultValue={range.to} max={today} required /></label>
        <button type="submit" className="eg-btn eg-btn--sm">Show</button>
        {range.clamped ? <small className="eg-muted">Adjusted to {MAX_RANGE_DAYS} days at most, up to today.</small> : null}
      </form>
      <div className="ecv-pd__dl" role="group" aria-label="Download Excel">
        <div className="ecv-pd__dl-btns">
          <a className="eg-btn eg-btn--sm eg-btn--primary" href={exportHref} download><Icon name="download" size={14} />Download Excel</a>
        </div>
        <small className="eg-muted">One workbook, three sheets with every picked plant on each: <b>15-min data</b> (demand, IEX, each solar source and grid per block, for the dates above), <b>ToD settlement</b> ({exportSpan} in full) and <b>Day wise</b> (the dates above). Figures JW doesn’t have read “No data available with JW”; solar a plant doesn’t take reads “-”.{blocksFit ? null : <b> The 15-minute sheet is left empty for a selection this large ({dataPlants.length} plants × {plantDays / dataPlants.length} days). To include it, pick fewer plants or a shorter range: up to {MAX_BLOCK_DAYS.toLocaleString('en-IN')} plant-days, such as 3 plants for a year.</b>}</small>
      </div>
      <Suspense key={`${dataPlants.join(',')}|${range.from}|${range.to}`} fallback={<PlantDataLoading />}>
        <PlantData userId={userId} plantIds={dataPlants} from={range.from} to={range.to} />
      </Suspense>
    </Card>
  );
}
