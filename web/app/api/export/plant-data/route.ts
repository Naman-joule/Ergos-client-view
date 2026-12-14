import { currentUser } from '@/lib/auth';
import { withUser } from '@/lib/db';
import { toCsv } from '@/lib/csv';
import { dataRange, loadPlantDays, parsePlantIds, visiblePlants, type DayStatus } from '@/lib/queries/plant-days';
import { istToday } from '@/lib/time';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const text = (status: number, msg: string) =>
  new Response(msg, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
const r2 = (v: number | null) => (v == null ? null : Math.round(v * 100) / 100);
const STATUS: Record<DayStatus, string> = { settled: 'Settled', provisional: 'Provisional (month in progress)', 'no-account': 'No UPSLDC account yet' };

/**
 * GET /api/export/plant-data?plants=<id,id,…>&from=<YYYY-MM-DD>&to=<YYYY-MM-DD>
 * CSV, one row per plant per day: consumption, settled IEX and solar, grid after settlement and excess.
 * Access is decided by the database: only plants visible to the signed-in user are included (RLS).
 */
export async function GET(req: Request) {
  const user = await currentUser();
  if (!user) return text(401, 'Sign in to export data.');
  if (!user.permissions.has('view_today')) return text(403, 'You do not have access to energy data.');
  const sp = new URL(req.url).searchParams;
  const ids = parsePlantIds(sp.get('plants'));
  if (!ids.length) return text(400, 'Pick at least one plant.');
  const { from, to } = dataRange(sp.get('from'), sp.get('to'), istToday());

  const out = await withUser(user.id, async (q) => {
    const plants = await visiblePlants(q, ids);
    return { plants, days: await loadPlantDays(q, plants, from, to) };
  });
  if (!out.plants.length) return text(404, 'Not found.');

  const byId = new Map(out.plants.map((p) => [p.plantId, p]));
  const csv = toCsv(
    ['Client', 'Plant', 'Date', 'Bill month', 'OA month', 'Status', 'Consumption (kWh)', 'IEX settled (kWh)', 'Solar settled (kWh)',
      'Grid after settlement (kWh)', 'Excess IEX (kWh)', 'Excess solar (kWh)'],
    out.days.map((d) => {
      const p = byId.get(d.plantId)!;
      return [p.client ?? '', p.name, d.date, d.bill, d.oaMonth, STATUS[d.status], r2(d.consumptionKwh), r2(d.iexKwh), r2(d.solarKwh),
        r2(d.gridKwh), r2(d.excessIexKwh), r2(d.excessSolarKwh)];
    }));
  const name = out.plants.length === 1 ? out.plants[0]!.name.replace(/[^\w]+/g, '_').replace(/^_|_$/g, '') : `${out.plants.length}_plants`;
  return new Response(csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${name}_${from}_to_${to}.csv"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
