import { Chip } from '@/components/ui/Chip';
import { Folder, Sheet } from '@/components/ui/Folder';
import { StatTile } from '@/components/ui/StatTile';
import { Track } from '@/components/ui/Track';
import { MonthChain, billChainSteps } from '@/components/widgets/savings/MonthChain';
import { addMonths, monthLabel } from '@/lib/bill-month';
import { inr } from '@/lib/format';
import { anchorKey, groupSummary } from '@/lib/group-overview';
import { meterFault } from '@/lib/meter-faults';
import { loadGroupSeries } from '@/lib/queries/group';
import type { PlantRow } from '@/lib/queries/scope';
import { GroupBucketsPanel } from './GroupBucketsPanel';

const MON3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayMon = (d: string) => `${Number(d.slice(8, 10))} ${MON3[Number(d.slice(5, 7)) - 1]}`;
const mwh = (kwh: number) => inr(kwh / 1000, 2);
const pct = (part: number, whole: number) => (whole > 0 ? `${((part / whole) * 100).toFixed(1)}%` : '—');
const EPS = 0.5;

/**
 * The Overview for a client's whole group: every plant added together. The folder holds the group's consumption and
 * how it was met; the tiles and the bucket card are the plant Overview's, summed plant by plant and window by window;
 * the table lists each plant, linking to its own Overview.
 */
export async function GroupOverview({ userId, clientId, plants, month, today }: {
  userId: number; clientId: number; plants: PlantRow[]; month: string; today: string;
}) {
  const current = today.slice(0, 7);
  const isCurrent = month === current;
  const isNext = month > current;
  const series = await loadGroupSeries(userId, plants.map((p) => p.plant_id), isCurrent ? undefined : month);
  const key = anchorKey(month, today);
  const day = key.slice(4);
  const sum = groupSummary(plants.map((p, i) => ({ id: p.plant_id, name: p.name, series: series[i] ?? null })), key);
  const t = sum.total;
  const g = sum.buckets;
  const billLabel = monthLabel(month);
  const oaMonth = addMonths(month, -1);
  const hasDemand = t.demandKwh > EPS;
  // a plant whose meter has under 80% of the days: its consumption (and so the group's) is short
  const shortMeter = isNext ? [] : sum.rows.filter((r) => r.days > 0 && r.withData < r.days * 0.8);
  const noOa = sum.rows.filter((r) => !r.hasOa);
  // plants whose meter reads wrong: their finished month comes from the read bill (lib/meter-faults.ts)
  const billRows = sum.rows.filter((r) => r.source === 'bill');
  const faultRows = billRows.filter((r) => meterFault(r.id, month));
  const noMeterRows = billRows.filter((r) => !meterFault(r.id, month));
  // the peak window of the window set with the most plants (plants on other windows have their own peak)
  const peak = (g?.sets[0]?.buckets ?? g?.buckets)?.find((b) => /peak/i.test(b.name ?? '') && !/off/i.test(b.name ?? ''));
  const consumptionWord = isNext ? 'Projected consumption' : isCurrent ? 'Consumption so far' : 'Consumption';
  const dateNote = isNext ? `${billLabel} · projected` : `${billLabel} · to ${dayMon(g?.days.to ?? day)}`;
  // solar banked in from last month and used (each plant into itself), and this month's surplus banked into the next
  const banked = t.bankUsedKwh > EPS ? ` · banked ${mwh(t.bankUsedKwh)}` : '';

  return (
    <>
      <div className="ecv-ov-top">
        <div className="ecv-month-card">
          <Folder sheets={<>
            <Sheet kicker="Plants">{sum.rows.filter((r) => r.demandKwh > EPS).length} of {plants.length}<b>{isNext ? 'Projected' : 'Metered'}</b></Sheet>
            {peak && peak.demandKwh > EPS ? <Sheet kicker={`Peak ${peak.label}`}>From the grid<b>{pct(peak.gridKwh, peak.demandKwh)}</b></Sheet> : null}
          </>}>
            <div className="eg-folder__head">
              <h2 className="eg-folder__title">Group consumption</h2>
              <p className="eg-folder__sub">All {plants.length} plants · {billLabel} bill</p>
            </div>
            {hasDemand ? (
              <div className="ecv-ov-hero">
                <div className="eg-overline ecv-on-folder-muted">{isNext ? 'Projected for the month' : isCurrent ? `Metered to ${dayMon(g?.days.to ?? day)}` : 'Metered over the month'}</div>
                <div className="ecv-big">{mwh(t.demandKwh)}<span> MWh</span></div>
                <div className="ecv-ov-hero__row">
                  <Chip lg>{pct(t.usedKwh, t.demandKwh)} met by open access</Chip>
                </div>
                <Track value={t.usedKwh / t.demandKwh} left={`OA ${mwh(t.usedKwh)} MWh`} leftNote={`IEX ${mwh(t.iexUsedKwh)} · solar ${mwh(t.solarUsedKwh)}${banked}`}
                  right={`Grid ${mwh(t.gridKwh)} MWh`} rightNote="Drawn from the DISCOM" />
              </div>
            ) : (
              <p className="ecv-on-folder-muted ecv-ov-hero">{isNext
                ? `No meter data yet to project ${billLabel} from.`
                : `No meter data for ${billLabel} yet.`}</p>
            )}
          </Folder>
          <MonthChain plain steps={billChainSteps(month)} />
        </div>

        <div className="ecv-tiles ecv-ov-tiles">
          <StatTile series="demand" label={consumptionWord} icon="gauge" date={`${plants.length} plants · ${dateNote}`}
            value={hasDemand ? mwh(t.demandKwh) : '—'} unit="MWh" />
          <StatTile series="iex" label={isNext ? 'OA used (projected)' : isCurrent ? 'OA used so far' : 'OA used'} icon="exchange"
            date={`of ${mwh(t.deliveredKwh - t.bankKwh)} MWh delivered for ${monthLabel(oaMonth)}${t.bankKwh > EPS ? ` + ${mwh(t.bankKwh)} banked` : ''}`}
            value={hasDemand ? mwh(t.usedKwh) : '—'} unit="MWh" foot={`IEX ${mwh(t.iexUsedKwh)} · solar ${mwh(t.solarUsedKwh)}${banked}`} />
          <StatTile series="grid" label="Grid after settlement" icon="tower" date={isNext ? 'Projected from the DISCOM' : 'Drawn from the DISCOM'}
            value={hasDemand ? mwh(t.gridKwh) : '—'} unit="MWh"
            foot={peak && peak.gridKwh > EPS ? `${mwh(peak.gridKwh)} MWh in the peak window` : undefined} />
          <StatTile series="iex" label="Excess OA" icon="bell" date="Unused, plant by plant"
            value={hasDemand ? mwh(t.leftKwh) : '—'} unit="MWh"
            foot={t.leftKwh > EPS ? `IEX ${mwh(t.iexLeftKwh)} · solar ${mwh(t.solarLeftKwh)}${t.bankOutKwh > EPS ? ` → banked ${mwh(t.bankOutKwh)}` : ''}`
              : undefined}
            footChip={shortMeter.length
              ? <Chip tone="warning" title={shortMeter.map((r) => `${r.name}: ${r.withData} of ${r.days} days metered`).join('; ')}>
                  {shortMeter.length === 1 ? 'Short meter' : `${shortMeter.length} short meters`}</Chip>
              : g?.days.partial ? <Chip tone="warning">{isNext ? 'Projected' : 'Provisional'}</Chip> : undefined} />
        </div>
      </div>

      <div className="ecv-ov-row ecv-ov-row--stack">
        <GroupBucketsPanel key={`group:${clientId}:${month}`} plantIds={plants.map((p) => p.plant_id)}
          plantNames={plants.map((p) => p.name)} current={month} today={today}
          initial={g} plantCount={plants.length} />
      </div>

      {billRows.length || noOa.length ? (
        <div className="ecv-group-notes">
          {faultRows.length ? <p className="eg-muted ecv-group-note">{faultRows.map((r) => r.name).join(', ')}: {meterFault(faultRows[0]!.id, month)?.note.replace(/^The plant meter/, 'the plant meter') ?? 'the meter reads wrong'}, so {billLabel} is taken from {faultRows.length === 1 ? 'its' : 'their'} read DISCOM bill (MWh = MVAh × power factor) rather than the meter. The day slider before the month’s last day still shows the meter.</p> : null}
          {noMeterRows.length ? <p className="eg-muted ecv-group-note">{noMeterRows.map((r) => r.name).join(', ')}: no meter data for {billLabel}, so the month is taken from {noMeterRows.length === 1 ? 'its' : 'their'} read DISCOM bill (MWh = MVAh × power factor), on the DISCOM tariff’s ToD windows.</p> : null}
          {noOa.length ? <p className="eg-muted ecv-group-note">{noOa.map((r) => r.name).join(', ')}: no OA figures for {monthLabel(oaMonth)}, so all of {noOa.length === 1 ? 'its' : 'their'} consumption is counted as grid and {noOa.length === 1 ? 'it is' : 'they are'} left out of the buckets.</p> : null}
        </div>
      ) : null}
    </>
  );
}
