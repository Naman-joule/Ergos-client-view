import { one, type SP } from '@/lib/page-params';
import { nextMonth } from '@/lib/planning/calendar';
import { istToday } from '@/lib/time';
import { planningPage } from '@/components/widgets/planning/frame';
import { Seasonality } from '@/components/widgets/planning/Seasonality';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Seasonality' };

export default async function SeasonalityPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams, now = istToday().slice(0, 7), y = Number(now.slice(0, 4)), years = [y, y + 1], asked = Number(one(sp.year));
  return planningPage('season', sp, async (_q, { plants, plant, client }) => <Seasonality key={client} plants={plants} plant={plant} client={client} years={years} year={years.includes(asked) ? asked : Number(nextMonth(now).slice(0, 4))} />);
}
