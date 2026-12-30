import 'server-only';
import { withUser, type Query } from '../db';
import { oaCostsIn, type OaCostsIn } from '../oa-buckets';
import type { OaSeries } from '../oa-series';
import { iexLandedByBlock } from './exchange';
import { loadSavedBill } from './plant-costs';
import { loadOaSeries } from './settlement';
import { latestEnergyAccountMonth } from './upsldc';

/** Plants read at once: each in its own transaction, so a group of plants doesn't queue on one connection. */
const AT_ONCE = 3;

/**
 * One read per plant, in the order given, AT_ONCE at a time. A plant the user can't see, or whose read fails, comes back
 * null (it is then left out, never guessed).
 */
async function eachPlant<T>(userId: number, plantIds: number[], what: string, read: (q: Query, id: number) => Promise<T>): Promise<(T | null)[]> {
  const out: (T | null)[] = new Array(plantIds.length).fill(null);
  let next = 0;
  const worker = async () => {
    while (next < plantIds.length) {
      const i = next++;
      const id = plantIds[i]!;
      try {
        out[i] = await withUser(userId, async (q) => {
          const [plant] = await q<{ plant_id: number }>(`SELECT plant_id FROM plant WHERE plant_id = $1`, [id]);
          return plant ? read(q, id) : null;
        });
      } catch (e) {
        console.error(`group ${what}: plant ${id}:`, e instanceof Error ? e.message : e);
        out[i] = null;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, plantIds.length) }, worker));
  return out;
}

/**
 * Each plant's timeline series (loadOaSeries) for the group Overview, in the order given. `month` as the plant timeline
 * takes it: undefined for the current month (its series carries next month too), else the month.
 */
export function loadGroupSeries(userId: number, plantIds: number[], month?: string): Promise<(OaSeries | null)[]> {
  return eachPlant(userId, plantIds, 'series', (q, id) => loadOaSeries(q, id, month));
}

/**
 * Each plant's realised costs for the bill month (OaCostsIn), for the group's buckets to price with: the same figures
 * the plant Overview prices its buckets with. A plant with no realised figures for the month comes back null.
 */
export function loadGroupCosts(userId: number, plantIds: number[], month: string, today: string): Promise<(OaCostsIn | null)[]> {
  return eachPlant(userId, plantIds, 'costs', async (q, id): Promise<OaCostsIn | null> => {
    const latest = await latestEnergyAccountMonth(q, id);
    const saved = await loadSavedBill(q, id, month, today, latest);
    if (!saved) return null;
    return oaCostsIn(saved.sv, await iexLandedByBlock(q, id, saved.oa, today));
  });
}
