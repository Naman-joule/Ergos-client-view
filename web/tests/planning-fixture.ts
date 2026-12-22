// A made-up plant for the planning tests. No figure here is a client's.
import { buildPlant } from '../lib/planning/baseline.ts';
import { monthDays } from '../lib/planning/calendar.ts';
import { planMonth, settlementOf, type PlanContext } from '../lib/planning/plan.ts';
import { priceBook } from '../lib/planning/price.ts';
import type { Landed, MeterDay, Plant, PlanInputs, PriceRow, TodWindow } from '../lib/planning/types.ts';
import type { ProductionModel } from '../lib/planning/production-model.ts';

export const MONTH = '2030-01';
export const LANDED: Landed = { perKwh: 2, cssPerKwh: 0.4, perDay: 1000, lossFactor: 0.9, maxError: 0, days: 60, from: '2029-10-01', to: '2029-11-29', source: 'made up' };

/** Four windows that cover the day once. */
export const WINDOWS: TodWindow[] = Array.from({ length: 96 }, (_, i) => {
  const h = Math.floor(i / 4), [tod, hours, name] = h < 5 || h >= 23 ? ['23 to 05', '23:00 to 05:00', 'Off-peak'] : h < 11 ? ['05 to 11', '05:00 to 11:00', 'Normal'] : h < 17 ? ['11 to 17', '11:00 to 17:00', 'Normal'] : ['17 to 23', '17:00 to 23:00', 'Peak'];
  return { block: i + 1, tod: tod!, hours: hours!, name: name! };
});
const RATE: Record<string, number> = { '05 to 11': 7, '11 to 17': 7, '17 to 23': 8, '23 to 05': 6 };

/** 100 days at 48 MWh (2 MW flat), every tenth day off, up to 30 November 2029. */
export function meterDays(perBlock = 500): MeterDay[] {
  return Array.from({ length: 100 }, (_, i) => {
    const date = new Date(Date.UTC(2029, 7, 23 + i)).toISOString().slice(0, 10), kwh = i % 10 === 9 ? perBlock / 4 : perBlock;
    return { date, demand: new Array<number>(96).fill(kwh), solar: Array.from({ length: 96 }, (_, b) => (b >= 32 && b < 64 ? 40 : 0)) };
  });
}
export const plant = (over: Partial<Plant> = {}): Plant => ({
  ...buildPlant({
    id: 1, label: 'T1', name: 'TEST PLANT 1', connectedMw: 4, days: meterDays(), history: null, gridSheet: [],
    bills: [{ month: '2029-10', pf: 1, fppaPct: 0, edPct: 0, rebatePct: 0, billableKva: 2500 }],
    billTod: Object.entries(RATE).map(([tod, rate]) => ({ month: '2029-10', tod, slabPct: tod === '05 to 11' ? 0 : 10, rate, kvah: 350_000 })),
  }, LANDED), ...over,
});

/** ₹/MWh for each block: cheap from 09:00 to 17:00, dear in the evening. */
export const price = (block: number) => (block > 36 && block <= 68 ? 1500 + block : block > 68 && block <= 92 ? 9000 : 3500);
export const forecast = (month = MONTH, f = price): PriceRow[] => monthDays(month).flatMap((date) => Array.from({ length: 96 }, (_, i) => ({ date, block: i + 1, price: f(i + 1), model: 'made_up' })));
/** Past days in which prices came in at 80% to 120% of the forecast. */
const past = () => { const fc = forecast('2029-11'); return { fc, act: fc.map((r) => ({ date: r.date, block: r.block, price: r.price * (0.8 + (0.4 * (Number(r.date.slice(8)) - 1)) / 29) })) }; };
export const prices = (month = MONTH, f = price) => { const { fc, act } = past(); return priceBook([...fc, ...forecast(month, f)], act, monthDays(month)); };

export const inputs = (over: Partial<PlanInputs> = {}): PlanInputs => ({ mode: 'season', off_days: [], mw_segments: [], pct_prev: null, qty: {}, settings: {}, ...over });
export function context(over: Partial<PlanContext> = {}): PlanContext {
  const p = over.plant ?? plant(), month = over.month ?? MONTH, model = over.model ?? null;
  return { plant: p, month, inputs: inputs(), limits: { noc_mw: 2, contract_kva: 5000, noc_valid_to: '2030-12-31' }, seasonChoice: 'normal', model, revision: null, settleWindows: WINDOWS, prices: prices(month),
    settlement: settlementOf(p, month, { inputs: null, rev: null, source: null }, 'normal', model, WINDOWS), ...over };
}
export const plan = (over: Partial<PlanContext> = {}) => planMonth(context(over));

export const SKUS = [
  { sku: 'AB100', name: 'Plain Sev 10 KG', uom: 'CAR', unitKg: 10, usualQty: 30_000 },
  { sku: 'AB200', name: 'Salted Mix 5 KG', uom: 'CAR', unitKg: 5, usualQty: 12_000 },
  { sku: 'AB300', name: 'Gift Pack', uom: 'PAC', unitKg: null, usualQty: 100 },
];
export const usual = Object.fromEntries(SKUS.map((s) => [s.sku, s.usualQty]));
/** Only what the input rules read. */
export const model = { skus: SKUS.map((s) => ({ ...s, family: 'SEV', recentQty: s.usualQty, lastMade: '2029-11-30' })) } as unknown as ProductionModel;
