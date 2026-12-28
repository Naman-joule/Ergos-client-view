import Link from 'next/link';
import { Chip } from '@/components/ui/Chip';
import { Folder, Sheet } from '@/components/ui/Folder';
import { StatTile } from '@/components/ui/StatTile';
import { Track } from '@/components/ui/Track';
import { MonthChain, billChainSteps } from '@/components/widgets/savings/MonthChain';
import { addMonths, monthLabel } from '@/lib/bill-month';
import { inr } from '@/lib/format';
import { anchorKey, groupSummary } from '@/lib/group-overview';
import { href } from '@/lib/page-params';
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
  const peak = g?.buckets.find((b) => /peak/i.test(b.name ?? '') && !/off/i.test(b.name ?? ''));
  const consumptionWord = isNext ? 'Projected consumption' : isCurrent ? 'Consumption so far' : 'Consumption';
  const dateNote = isNext ? `${billLabel} · projected` : `${billLabel} · to ${dayMon(g?.days.to ?? day)}`;
  const plantHref = (id: number) => href('/', { client: clientId, plant: id, month });
  // solar banked in from last month and used (each plant into itself), and this month's surplus banked into the next
  const banked = t.bankUsedKwh > EPS ? ` · banked ${mwh(t.bankUsedKwh)}` : '';
  const hasBanking = sum.rows.some((r) => r.bankKwh > EPS || r.bankOutKwh > EPS);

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
                  <a className="eg-btn eg-btn--sm ecv-ov-hero__link" href="#by-plant">By plant</a>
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
              : t.overCapKwh > EPS ? `Over ${monthLabel(oaMonth)} use ${mwh(t.overCapKwh)} lapsed` : undefined}
            footChip={shortMeter.length
              ? <Chip tone="warning" title={shortMeter.map((r) => `${r.name}: ${r.withData} of ${r.days} days metered`).join('; ')}>
                  {shortMeter.length === 1 ? 'Short meter' : `${shortMeter.length} short meters`}</Chip>
              : g?.days.partial ? <Chip tone="warning">{isNext ? 'Projected' : 'Provisional'}</Chip> : undefined} />
        </div>
      </div>

      <div className="ecv-ov-row ecv-ov-row--stack">
        <GroupBucketsPanel key={`group:${clientId}:${month}`} plantIds={plants.map((p) => p.plant_id)} current={month} today={today}
          initial={g} plantCount={plants.length} />
      </div>

      <section id="by-plant" className="eg-card ecv-pd-anchor" aria-label="By plant">
        <div className="eg-card__head">
          <div>
            <h3 className="eg-card__title">By plant</h3>
            <p className="eg-card__sub">Each plant’s consumption and how it was met, {isNext ? 'projected for' : 'to'} {dayMon(day)} · a plant opens its own Overview</p>
          </div>
        </div>
        <div className="ecv-table-wrap">
          <table className="ecv-table ecv-group-table">
            <thead>
              <tr><th>Plant</th><th className="num">Consumption<small>MWh</small></th><th className="num">Of group</th><th className="num">IEX<small>MWh</small></th>
                <th className="num">Solar<small>MWh</small></th>{hasBanking ? <th className="num">Banked in<small>used · MWh</small></th> : null}<th className="num">Grid<small>MWh</small></th><th>Mix</th><th className="num">Excess OA<small>MWh</small></th>
                {hasBanking ? <th className="num">Banks out<small>MWh</small></th> : null}<th>Meter</th></tr>
            </thead>
            <tbody>
              {sum.rows.map((r) => {
                const d = r.demandKwh;
                const w = (v: number) => (d > 0 ? `${(v / d) * 100}%` : '0%');
                return (
                  <tr key={r.id}>
                    <td className="nowrap"><Link className="ecv-link" href={plantHref(r.id)}>{r.name}</Link></td>
                    <td className="num">{d > EPS ? mwh(d) : '—'}</td>
                    <td className="num">{pct(d, t.demandKwh)}</td>
                    <td className="num">{r.iexUsedKwh > EPS ? mwh(r.iexUsedKwh) : '—'}</td>
                    <td className="num">{r.solarUsedKwh > EPS ? mwh(r.solarUsedKwh) : '—'}</td>
                    {hasBanking ? <td className="num">{r.bankUnknown ? <Chip tone="warning" title="The month before's meter is short, so its surplus isn't known">Not known</Chip>
                      : r.bankKwh > EPS ? <span title={`${mwh(r.bankKwh)} MWh banked in · ${mwh(r.bankLeftKwh)} ${isNext || isCurrent ? 'not used yet' : 'lapsed'}`}>{mwh(r.bankUsedKwh)}</span> : '—'}</td> : null}
                    <td className="num">{d > EPS ? mwh(r.gridKwh) : '—'}</td>
                    <td>
                      {d > EPS ? (
                        <div className="ecv-group-mix" role="img" aria-label={`IEX ${pct(r.iexUsedKwh, d)}, banked solar ${pct(r.bankUsedKwh, d)}, solar ${pct(r.solarUsedKwh, d)}, grid ${pct(r.gridKwh, d)}`}>
                          {r.iexUsedKwh > EPS ? <i className="ecv-ov-sw--iex" style={{ width: w(r.iexUsedKwh) }} /> : null}
                          {r.bankUsedKwh > EPS ? <i className="ecv-ov-sw--bank" style={{ width: w(r.bankUsedKwh) }} /> : null}
                          {r.solarUsedKwh > EPS ? <i className="ecv-ov-sw--solar" style={{ width: w(r.solarUsedKwh) }} /> : null}
                          {r.gridKwh > EPS ? <i className="ecv-ov-sw--grid" style={{ width: w(r.gridKwh) }} /> : null}
                        </div>
                      ) : null}
                    </td>
                    <td className="num">{r.iexLeftKwh + r.bankLeftKwh + r.solarLeftKwh > EPS ? mwh(r.iexLeftKwh + r.bankLeftKwh + r.solarLeftKwh) : '—'}</td>
                    {hasBanking ? <td className="num">{r.bankOutUnknown ? <Chip tone="warning" title="This month's meter is short, so its surplus solar can't be told from missing meter data">Not known</Chip>
                      : r.bankOutKwh > EPS ? mwh(r.bankOutKwh) : '—'}</td> : null}
                    <td className="nowrap">
                      {!r.hasOa ? <Chip tone="warning">{series[plants.findIndex((p) => p.plant_id === r.id)] ? 'No OA account' : 'Not loaded'}</Chip>
                        : isNext ? <Chip>{r.source === 'forecast' ? 'Forecast' : 'Projected'}</Chip>
                        : r.source === 'bill' ? <Chip tone="accent" title={`${meterFault(r.id, month)?.note ?? 'The meter reads wrong'}: the month is taken from DISCOM bill${r.billNo ? ` ${r.billNo}` : ''} (MWh = MVAh × power factor)`}>DISCOM bill</Chip>
                        : <Chip tone={r.withData < r.days * 0.8 ? 'warning' : 'accent'}>{r.withData} of {r.days} days</Chip>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr><td>{plants.length} plants</td><td className="num">{mwh(t.demandKwh)}</td><td className="num">100%</td><td className="num">{mwh(t.iexUsedKwh)}</td>
                <td className="num">{mwh(t.solarUsedKwh)}</td>{hasBanking ? <td className="num">{mwh(t.bankUsedKwh)}</td> : null}<td className="num">{mwh(t.gridKwh)}</td><td /><td className="num">{mwh(t.leftKwh)}</td>
                {hasBanking ? <td className="num">{mwh(t.bankOutKwh)}</td> : null}<td /></tr>
            </tfoot>
          </table>
        </div>
        {billRows.length ? <p className="eg-muted ecv-group-note">{billRows.map((r) => r.name).join(', ')}: {meterFault(billRows[0]!.id, month)?.note.replace(/^The plant meter/, 'the plant meter') ?? 'the meter reads wrong'}, so {billLabel} is taken from {billRows.length === 1 ? 'its' : 'their'} read DISCOM bill (MWh = MVAh × power factor) rather than the meter. The day slider before the month’s last day still shows the meter.</p> : null}
        {noOa.length ? <p className="eg-muted ecv-group-note">{noOa.map((r) => r.name).join(', ')}: no OA figures for {monthLabel(oaMonth)}, so all of {noOa.length === 1 ? 'its' : 'their'} consumption is counted as grid and {noOa.length === 1 ? 'it is' : 'they are'} left out of the buckets.</p> : null}
      </section>
    </>
  );
}
