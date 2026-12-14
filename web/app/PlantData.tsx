import { withUser } from '@/lib/db';
import { loadPlantDays, visiblePlants, type PlantDay } from '@/lib/queries/plant-days';
import { inr } from '@/lib/format';
import { Chip } from '@/components/ui/Chip';
import { Empty } from '@/components/ui/Empty';

const MON3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const day = (d: string) => `${Number(d.slice(8, 10))} ${MON3[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
const mwh = (kwh: number | null) => (kwh == null ? '—' : inr(kwh / 1000, 2));

type Sum = { consumption: number; iex: number; solar: number; grid: number; excess: number; days: number; unsettled: number; provisional: number; noMeter: number };
const zero = (): Sum => ({ consumption: 0, iex: 0, solar: 0, grid: 0, excess: 0, days: 0, unsettled: 0, provisional: 0, noMeter: 0 });
function add(s: Sum, d: PlantDay) {
  s.days++;
  s.consumption += d.consumptionKwh ?? 0;
  if (d.consumptionKwh == null) s.noMeter++;
  if (d.status === 'no-account') { s.unsettled++; return; }
  if (d.status === 'provisional') s.provisional++;
  s.iex += d.iexKwh ?? 0; s.solar += d.solarKwh ?? 0; s.grid += d.gridKwh ?? 0;
  s.excess += (d.excessIexKwh ?? 0) + (d.excessSolarKwh ?? 0);
}

/** Figures for the picked plants and dates: a row per plant, then the days (all picked plants together). */
export async function PlantData({ userId, plantIds, from, to }: { userId: number; plantIds: number[]; from: string; to: string }) {
  const { plants, days } = await withUser(userId, async (q) => {
    const plants = await visiblePlants(q, plantIds);
    return { plants, days: await loadPlantDays(q, plants, from, to) };
  });
  if (!plants.length) return <Empty title="Pick at least one plant" icon="factory">Choose plants above, then Show.</Empty>;

  const perPlant = new Map(plants.map((p) => [p.plantId, zero()]));
  const perDay = new Map<string, Sum>();
  const total = zero();
  for (const d of days) {
    add(perPlant.get(d.plantId)!, d);
    const s = perDay.get(d.date) ?? zero();
    perDay.set(d.date, s);
    add(s, d);
    add(total, d);
  }
  const notes = (s: Sum, plantsIn = 1) => {
    const out: { tone: 'warning' | 'default'; text: string }[] = [];
    if (s.unsettled) out.push({ tone: 'warning', text: s.unsettled === s.days ? 'Not settled yet' : `${Math.round(s.unsettled / plantsIn)} day${s.unsettled / plantsIn === 1 ? '' : 's'} not settled` });
    if (s.provisional) out.push({ tone: 'default', text: 'Provisional' });
    if (s.noMeter === s.days) out.push({ tone: 'default', text: 'No meter data' });
    return out;
  };
  const row = (s: Sum) => (
    <>
      <td className="num">{mwh(s.consumption)}</td>
      <td className="num">{s.unsettled === s.days ? '—' : mwh(s.iex)}</td>
      <td className="num">{s.unsettled === s.days ? '—' : mwh(s.solar)}</td>
      <td className="num">{s.unsettled === s.days ? '—' : mwh(s.grid)}</td>
      <td className="num">{s.unsettled === s.days || s.excess < 0.5 ? '—' : mwh(s.excess)}</td>
    </>
  );
  const head = (first: string) => (
    <thead><tr>
      <th>{first}</th><th className="num">Consumption</th><th className="num">IEX settled</th><th className="num">Solar settled</th>
      <th className="num">Grid after settlement</th><th className="num">Excess</th><th aria-label="Status" />
    </tr></thead>
  );
  const dates = [...perDay.keys()].sort().reverse();

  return (
    <div className="ecv-pd">
      <div className="ecv-table-wrap">
        <table className="ecv-table ecv-pd__table">
          {head('Plant')}
          <tbody>
            {plants.map((p) => {
              const s = perPlant.get(p.plantId)!;
              return (
                <tr key={p.plantId}>
                  <td><b>{p.name}</b>{p.client ? <small className="eg-muted"> · {p.client}</small> : null}</td>
                  {row(s)}
                  <td>{notes(s).map((n) => <Chip key={n.text} tone={n.tone}>{n.text}</Chip>)}</td>
                </tr>
              );
            })}
          </tbody>
          {plants.length > 1 ? (
            <tfoot><tr><th>All {plants.length} plants</th>{row(total)}<td /></tr></tfoot>
          ) : null}
        </table>
      </div>

      {dates.length ? (
        <details className="ecv-pd__days" open={dates.length <= 31}>
          <summary>By day · {dates.length} day{dates.length === 1 ? '' : 's'}{plants.length > 1 ? `, all ${plants.length} plants together` : ''} · MWh</summary>
          <div className="ecv-table-wrap ecv-pd__scroll">
            <table className="ecv-table ecv-pd__table">
              {head('Date')}
              <tbody>
                {dates.map((d) => {
                  const s = perDay.get(d)!;
                  return (
                    <tr key={d}>
                      <td>{day(d)} <small className="eg-muted">{WD[new Date(`${d}T00:00:00Z`).getUTCDay()]}</small></td>
                      {row(s)}
                      <td>{notes(s, plants.length).map((n) => <Chip key={n.text} tone={n.tone}>{n.text}</Chip>)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </details>
      ) : <p className="eg-muted">No days in this range yet.</p>}
    </div>
  );
}

export function PlantDataLoading() {
  return <div className="ecv-sx-loading" aria-busy="true" aria-label="Loading data"><span /><span /><span /></div>;
}
