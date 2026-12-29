import 'server-only';
import { withUser } from '../db';
import type { OaSeries } from '../oa-series';
import { loadOaSeries } from './settlement';

/** Plants read at once: each in its own transaction, so a group of plants doesn't queue on one connection. */
const AT_ONCE = 3;

/**
 * Each plant's timeline series (loadOaSeries) for the group Overview, in the order given. A plant the user can't see,
 * or whose read fails, comes back null (it is then left out, never guessed). `month` as the plant timeline takes it:
 * undefined for the current month (its series carries next month too), else the month.
 */
export async function loadGroupSeries(userId: number, plantIds: number[], month?: string): Promise<(OaSeries | null)[]> {
  const out: (OaSeries | null)[] = new Array(plantIds.length).fill(null);
  let next = 0;
  const worker = async () => {
    while (next < plantIds.length) {
      const i = next++;
      const id = plantIds[i]!;
      try {
        out[i] = await withUser(userId, async (q) => {
          const [plant] = await q<{ plant_id: number }>(`SELECT plant_id FROM plant WHERE plant_id = $1`, [id]);
          return plant ? loadOaSeries(q, id, month) : null;
        });
      } catch (e) {
        console.error(`group series: plant ${id}:`, e instanceof Error ? e.message : e);
        out[i] = null;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, plantIds.length) }, worker));
  return out;
}
