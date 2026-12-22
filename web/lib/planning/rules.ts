// The rules around a plan: what may be saved, how a locked plan is revised, and what still has to hold before bids go out. Pure.
import { MONTH_RE, monthDays, monthName } from './calendar.ts';
import type { ProductionModel } from './production-model.ts';
import { DEFAULT_SETTINGS, SEASON_FACTORS, type KeptDay, type LimitEntry, type Limits, type PlanInputs, type PlanMode, type PlanResult, type PlanSettings, type Revision, type SeasonChoice } from './types.ts';

/** A refusal in words for the person using the page. */
export class PlanError extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}

export const emptyInputs = (): PlanInputs => ({ mode: 'season', off_days: [], mw_segments: [], pct_prev: null, qty: {}, settings: {} });

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const own = (o: Record<string, unknown>, k: string) => (Object.hasOwn(o, k) ? o[k] : undefined);

/** A finite number within the range, or null. Text such as '1,250' is not a number here: the pages send numbers. */
export function num(v: unknown, lo: number, hi: number): number | null {
  if (typeof v !== 'number' && !(typeof v === 'string' && v.trim() !== '')) return null;
  const f = Number(v);
  return Number.isFinite(f) && f >= lo && f <= hi ? f : null;
}

/** Each SKU's average month; in a revision, its share for the days still to plan. */
export function usualQty(model: ProductionModel, month: string, rev: Pick<Revision, 'from'> | null): Record<string, number> {
  const days = monthDays(month), f = rev ? days.filter((d) => d >= rev.from).length / days.length : 1;
  return Object.fromEntries(model.skus.map((s) => [s.sku, s.usualQty * f]));
}
/** The quantities a production plan starts from: the average month at the season's level. */
export const seasonQty = (model: ProductionModel, month: string, choice: SeasonChoice, rev: Pick<Revision, 'from'> | null): Record<string, number> =>
  Object.fromEntries(Object.entries(usualQty(model, month, rev)).map(([k, v]) => [k, Math.round(v * SEASON_FACTORS[choice])]));

/** Only known modes, days of the month, finite numbers and known SKUs. In a revision, the earlier days keep their days off. */
export function cleanInputs(body: unknown, c: { month: string; choice: SeasonChoice; model: ProductionModel | null; rev: Revision | null }): PlanInputs {
  const b = isObj(body) ? body : {}, days = new Set(monthDays(c.month)), kept: Record<string, KeptDay> = c.rev?.days ?? {};
  const day = (v: unknown) => (typeof v === 'string' && days.has(v) ? v : null);
  let mode: PlanMode = (['season', 'production', 'mw', 'pct_prev'] as const).find((m) => m === b.mode) ?? 'season';
  if (mode === 'production' && !c.model) mode = 'season';

  const segs: PlanInputs['mw_segments'] = [];
  for (const s of (Array.isArray(b.mw_segments) ? b.mw_segments : []).slice(0, 12)) {
    const mw = isObj(s) ? num(s.mw, 0, 100) : null;
    if (mw == null) continue;
    const from = day((s as Record<string, unknown>).from), to = day((s as Record<string, unknown>).to);
    if (from && to && from > to) throw new PlanError(`Operating level of ${mw} MW: its first day (${from}) is after its last day (${to}).`);
    segs.push({ mw, from, to });
  }

  let qty: Record<string, number> = {};
  if (mode === 'production') {
    const sent = isObj(b.qty) ? b.qty : {};
    for (const { sku } of c.model!.skus) { const f = num(own(sent, sku), 0, 1e9); if (f != null) qty[sku] = f; }
    if (!Object.keys(qty).length) qty = seasonQty(c.model!, c.month, c.choice, c.rev);
  }

  const sent = isObj(b.settings) ? b.settings : {}, settings: PlanSettings = {};
  const buffer = num(sent.quantity_buffer, -1e9, 1e9), margin = num(sent.price_margin, -1e9, 1e9), least = num(sent.min_day_savings, -1e9, 1e9), fppa = num(sent.fppa_pct, -50, 50);
  if (buffer != null) settings.quantity_buffer = Math.min(Math.max(buffer, 0), 0.9);
  if (margin != null) settings.price_margin = Math.min(Math.max(margin, 0), 0.9);
  if (least != null) settings.min_day_savings = least;
  if (fppa != null) settings.fppa_pct = fppa;

  const off = new Set([...(Array.isArray(b.off_days) ? b.off_days : []).map(day).filter((d): d is string => !!d && !kept[d]), ...Object.keys(kept).filter((d) => kept[d]!.kind === 'off')]);
  return { mode, off_days: [...off].sort(), mw_segments: segs, pct_prev: mode === 'pct_prev' ? num(b.pct_prev, -90, 300) : null, qty, settings };
}

/** A plan with production chosen but no quantities saved starts from the season's level of the average month. */
export function withQty(inputs: PlanInputs, month: string, choice: SeasonChoice, model: ProductionModel | null, rev: Revision | null): PlanInputs {
  return inputs.mode === 'production' && model && !Object.keys(inputs.qty ?? {}).length ? { ...inputs, qty: seasonQty(model, month, choice, rev) } : inputs;
}

export function cleanMonth(v: unknown): string {
  if (typeof v !== 'string' || !MONTH_RE.test(v) || v < '2026-01' || v > '2035-12') throw new PlanError('Pick a month to plan.');
  return v;
}
export const cleanReason = (v: unknown): string => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 300) : '');
export const cleanName = (v: unknown, fallback: string): string =>
  (typeof v === 'string' ? v.split(/[\\/]/).at(-1)!.replace(/[\u0000-\u001f\u007f]+/g, '').trim().slice(-120) : '') || fallback;

/** NOC, its last day and contract demand; an empty box clears that limit. */
export function cleanLimits(b: unknown): LimitEntry {
  if (!isObj(b)) throw new PlanError('Send the NOC, its last day and the contract demand.');
  const one = (k: 'noc_mw' | 'contract_kva', label: string, hi: number) => {
    const v = b[k];
    if (v == null || v === '') return null;
    const f = num(v, 0, hi);
    if (f == null) throw new PlanError(`${label} must be a number from 0 to ${hi.toLocaleString('en-IN')}.`);
    return f;
  };
  let to: string | null = null;
  if (b.noc_valid_to != null && b.noc_valid_to !== '') {
    const s = String(b.noc_valid_to), t = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00Z`) : null;
    if (!t || Number.isNaN(t.getTime()) || t.toISOString().slice(0, 10) !== s) throw new PlanError('The NOC’s last day is not a date.');
    to = s;
  }
  return { noc_mw: one('noc_mw', 'NOC', 100), contract_kva: one('contract_kva', 'Contract demand', 100_000), noc_valid_to: to };
}

/** {'01': 'lean', …}: only months away from Normal are kept. */
export function cleanSeason(b: unknown): Record<string, SeasonChoice> {
  if (!isObj(b)) throw new PlanError('Send a level for each month.');
  return Object.fromEntries(Object.entries(b).filter(([m, v]) => /^(0[1-9]|1[0-2])$/.test(m) && (v === 'lean' || v === 'high'))) as Record<string, SeasonChoice>;
}

/** The draft that replaces a locked plan from `start`: every earlier day keeps its bids, and SKU quantities become those of the days still to plan. */
export function reviseInputs(c: { month: string; inputs: PlanInputs; old: Revision | null; start: string; reason: string; today: string }): PlanInputs {
  const days = monthDays(c.month);
  if (!days.includes(c.start)) throw new PlanError(`Pick a day in ${monthName(c.month)}.`);
  if (c.start <= c.today) throw new PlanError('Bidding for today and earlier has closed. Pick a later day.');
  if (!c.reason) throw new PlanError('Say why the plan is revised.');
  const off = new Set(c.inputs.off_days ?? []), span = (a: string) => days.filter((d) => d >= a && !off.has(d)).length;
  const f = span(c.start) / Math.max(span(c.old?.from ?? days[0]!), 1);
  const { season_choice: _, ...rest } = structuredClone(c.inputs);
  return { ...rest, qty: Object.fromEntries(Object.entries(rest.qty ?? {}).map(([k, v]) => [k, Math.round(v * f * 10) / 10])) };
}

/** Why a locked plan's bids may no longer go out: the bids are fixed, the limits are today's. */
export function heldBack(res: Pick<PlanResult, 'blocks' | 'checks'>, now: Limits, label: string): string | null {
  if (now.noc_mw == null) return `Enter the NOC for ${label} first.`;
  const bad = res.checks.filter((k) => !k.ok);
  if (bad.length) return `Checks failed: ${bad.map((k) => k.check).join(', ')}.`;
  const bids = res.blocks.filter((b) => b.mw > 0 && !b.kept), top = Math.max(0, ...bids.map((b) => b.mw));
  if (top > now.block_cap_mw + 1e-9) return `The plan bids up to ${top} MW, above today’s limit of ${Math.round(now.block_cap_mw * 100) / 100} MW. Unlock it or revise it.`;
  if (now.noc_valid_to && bids.some((b) => b.date > now.noc_valid_to!)) return `The NOC now ends on ${now.noc_valid_to}, and the plan bids after that. Unlock it or revise it.`;
  return null;
}

/** The same text for the same content, whatever order its keys came in. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (isObj(v)) return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}
/** What a lock stands for: the choices, the limits, the month it settles against, and every bid. */
export const lockedContent = (r: PlanResult, inputs: PlanInputs, rev: Revision | null, through: string | null): string => canonical({
  plant: r.plant, month: r.month, inputs, limits: r.limits, settlement: r.settlement, through,
  revision: rev ? { from: rev.from, days: rev.days } : null, bids: r.blocks.map((b) => [b.mw, b.maxPrice]),
});

export { DEFAULT_SETTINGS };
