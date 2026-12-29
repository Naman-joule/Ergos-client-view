import 'server-only';
import type { Query } from '../db';
import type { BillMonth } from '../bill-month';
import type { PlantRow } from './scope';
import type { PlantMonth } from '../consolidated-billing';
import { loadEnergyAccount } from './upsldc';
import { loadRealisedInputs } from './realised';
import { loadDiscomBill } from './bill-reading';

/**
 * Each plant's figures for one bill month, for "All plants": the same loaders the single-plant page uses, one plant at
 * a time. The bill documents (uploaded files, pages) are not loaded: that view doesn't show them.
 */
export async function loadPlantMonths(q: Query, plants: PlantRow[], bm: BillMonth,
  want: { savings: boolean; billing: boolean }): Promise<PlantMonth[]> {
  const [y, m] = bm.trade.from.split('-').map(Number) as [number, number];
  const out: PlantMonth[] = [];
  for (const p of plants) {
    const account = want.savings ? await loadEnergyAccount(q, p.plant_id, y, m) : [];
    const inputs = account.length ? await loadRealisedInputs(q, p.plant_id, bm.trade.from.slice(0, 7), bm.bill) : null;
    const discom = want.billing ? await loadDiscomBill(q, p.plant_id, bm.bill) : null;
    out.push({ plantId: p.plant_id, plantName: p.name, account, inputs, discom });
  }
  return out;
}
