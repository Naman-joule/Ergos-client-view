import { requireUser } from '@/lib/auth';
import { withUser } from '@/lib/db';
import { syncLagMinutes } from '@/lib/queries/sync';
import { currentBlock } from '@/lib/time';
import { Shell } from '@/components/shell/Shell';
import { IexBilling } from '@/components/widgets/iex-billing/IexBilling';
import './iex-billing.css';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Billing account' };

/** Billing account (IEX billing): the plant's traded days by month, and one combined PDF asking for their money or for an advance. Staff only. */
export default async function IexBillingPage() {
  const user = await requireUser('iex_billing');
  const lag = await withUser(user.id, syncLagMinutes);
  return (
    <Shell user={user} page="iexbill" liveBlock={currentBlock()} syncLag={lag} themeMode="light">
      <IexBilling />
    </Shell>
  );
}
