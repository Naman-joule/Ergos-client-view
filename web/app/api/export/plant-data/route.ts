import { Readable } from 'node:stream';
import { currentUser } from '@/lib/auth';
import { withUser } from '@/lib/db';
import { plantWorkbook } from '@/lib/plant-export';
import { dataRange, loadPlantDays, parsePlantIds, visiblePlants, type PlantRef } from '@/lib/queries/plant-days';
import { MAX_BLOCK_MONTHS, billMonths, loadPlantBlocks, loadPlantTod, type TodRow } from '@/lib/queries/plant-tod';
import { istToday } from '@/lib/time';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const text = (status: number, msg: string) =>
  new Response(msg, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });

/**
 * GET /api/export/plant-data?plants=<id,id,…>&from=<YYYY-MM-DD>&to=<YYYY-MM-DD>
 * One Excel workbook (lib/plant-export.ts): summaries of all the plants, then each plant's sheets together:
 *   ToD     one row per bill and ToD window: the OA month's IEX and solar settled against the consumption month
 *   Daily   one row per day of the range: the bill's settlement shared over its days
 *   15-min  one row per day and 15-minute block: IEX and solar of the OA month and metered consumption of the
 *           consumption month, as recorded. Nothing is settled per block. Left out above MAX_BLOCK_MONTHS
 * ToD and 15-min cover every bill the range touches, whole: a bill can't be settled on part of its month.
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
  const bills = billMonths(from, to);
  const meta = { generatedAt: new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ') };

  const plants = await withUser(user.id, (q) => visiblePlants(q, ids));
  if (!plants.length) return text(404, 'Not found.');
  // a transaction per plant, so one connection isn't held through a long export
  const tod: TodRow[] = [];
  const blocks: Awaited<ReturnType<typeof loadPlantBlocks>>[] | null = plants.length * bills.length <= MAX_BLOCK_MONTHS ? [] : null;
  for (const p of plants) {
    await withUser(user.id, async (q) => {
      tod.push(...await loadPlantTod(q, p, bills));
      blocks?.push(await loadPlantBlocks(q, p, bills));
    });
  }
  const days = await withUser(user.id, (q) => loadPlantDays(q, plants, from, to));
  return xlsx(await plantWorkbook({ plants, bills, range: { from, to }, tod, days, blocks, meta }), `${fileStem(plants)}_settlement_${span(bills)}`);
}

const fileStem = (plants: PlantRef[]) => (plants.length === 1 ? plants[0]!.name.replace(/[^\w]+/g, '_').replace(/^_|_$/g, '') : `${plants.length}_plants`);
const span = (bills: string[]) => (bills.length === 1 ? bills[0] : `${bills[0]}_to_${bills[bills.length - 1]}`);
/** Streamed: block workbooks pass the host's size limit for a buffered answer. */
const xlsx = (body: Readable, name: string) => new Response(Readable.toWeb(body) as ReadableStream<Uint8Array>, {
  headers: {
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': `attachment; filename="${name}.xlsx"`,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  },
});
