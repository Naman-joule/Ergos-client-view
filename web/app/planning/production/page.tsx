import type { SP } from '@/lib/page-params';
import { planningPage } from '@/components/widgets/planning/frame';
import { Production } from '@/components/widgets/planning/Production';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Production' };

export default async function ProductionPage({ searchParams }: { searchParams: Promise<SP> }) {
  return planningPage('production', await searchParams, async (_q, { plants, plant, client }) => <Production plants={plants} plant={plant} client={client} />);
}
