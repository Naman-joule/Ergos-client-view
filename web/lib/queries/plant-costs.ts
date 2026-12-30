import 'server-only';
import type { Query } from '../db';
import { addMonths, billOfTrade } from '../bill-month';
import { billSavings } from '../realised-bill';
import { loadRealised as loadRealisedInputs } from './settlement';
import { loadEnergyAccount } from './upsldc';

/**
 * The realised savings of the bill for `month` (the consumption month): priced on the OA account of the month before
 * it; while the month runs and that account isn't in yet, on the plant's latest account, once its bill is due. Null
 * when there is no account to price it on. The plant Overview and the group Overview both price their buckets with it.
 */
export async function loadSavedBill(q: Query, plantId: number, month: string, today: string, latestAccount: string | null) {
  const current = today.slice(0, 7);
  const targetOa = addMonths(month, -1);
  const [ty, tm] = targetOa.split('-').map(Number) as [number, number];
  const targetAccount = await loadEnergyAccount(q, plantId, ty, tm);
  if (targetAccount.length) {
    const inputs = await loadRealisedInputs(q, plantId, targetOa, month);
    return { bill: month, oa: targetOa, sv: billSavings(targetAccount, inputs) };
  }
  if (month === current && latestAccount) {
    const bill = billOfTrade(`${latestAccount}-01`);
    if (bill <= current) {
      const [y, m] = latestAccount.split('-').map(Number) as [number, number];
      const account = await loadEnergyAccount(q, plantId, y, m);
      if (account.length) {
        const inputs = await loadRealisedInputs(q, plantId, latestAccount, bill);
        return { bill, oa: latestAccount, sv: billSavings(account, inputs) };
      }
    }
  }
  return null;
}
