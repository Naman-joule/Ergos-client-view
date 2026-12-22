import { one, type SP } from '@/lib/page-params';
import { planStatuses } from '@/lib/planning-service';
import { nextMonth, shiftMonth } from '@/lib/planning/calendar';
import { istToday } from '@/lib/time';
import { planningPage } from '@/components/widgets/planning/frame';
import { MonthPlan } from '@/components/widgets/planning/MonthPlan';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Month plan' };

export default async function MonthPlanPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams, now = istToday().slice(0, 7), months = Array.from({ length: 10 }, (_, i) => shiftMonth(now, i - 3)), asked = one(sp.month);
  const month = asked && months.includes(asked) ? asked : nextMonth(now);
  return planningPage('plan', sp, async (q, { plants, plant }) => {
    const st = (await planStatuses(q, month)).filter((p) => plants.some((x) => x.id === p.id));
    return <MonthPlan key={plant} plants={st} months={months} month={month} plant={plant} />;
  });
}
