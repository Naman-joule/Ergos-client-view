// A plain-language strategy note for a locked month plan, written by Claude from the optimiser's numbers. A port of
// forecast/pipeline/strategy_note.py: same model, prompt and summary. The optimiser decides every bid; the note only
// explains the plan to the people who read the bid sheets, and is told to use no number that is not in what it is given.
import 'server-only';
import Anthropic from '@anthropic-ai/sdk';
import type { PlanInputs, PlanResult } from './types.ts';

export const NOTE_MODEL = 'claude-opus-5-5';

const SYSTEM = `You write the strategy note that goes on the summary sheet of a factory's monthly IEX day-ahead bid plan in India.
Readers: the factory's energy manager and the client's management. Plain English, short sentences, no jargon beyond IEX, MCP,
ToD, NOC, DISCOM.

Rules:
- Use only numbers that appear in the JSON you are given. Do not compute new figures beyond simple rounding, and never invent
  prices, dates or quantities. If something is not in the data, say it is not known.
- The bids were set by a deterministic optimiser; you explain them, you do not change or second-guess them.
- Settlement: energy bought in this month is set off in the next month's DISCOM bill (settlement.month), per ToD bucket over
  the month, not per 15-minute block. Say so once, and place the savings in that bill.
- Solar in the data is open-access solar: it comes from a solar farm through the grid, not from the factory's own site. Always call
  it open-access solar.
- Write in rupees with Indian digit grouping (e.g. Rs 10,76,394) and energy in MWh.

Structure, under 350 words, plain text with these headings on their own lines:
Month strategy: 3-5 sentences: the level planned and where it came from, which ToD buckets carry the IEX and why (price vs
the grid tariff, the quantity cap in the settings, solar), the expected savings and the low/high price range.
Limits: one or two sentences on the NOC, contract demand and the block cap, and any flag to act on.
Days to watch: up to five bullet lines ("- 12 Jan: ...") for days with the largest or the most price-sensitive bids, or days
off, taken from the days table.
Before each day: one sentence: re-run with the day-ahead price forecast before submitting.`;

/** As stored with the locked plan; shown and put in the Excel summary only while `hash` is the plan's. */
export interface StrategyNote { text: string; hash: string; model: string; at: string; by: string; inputTokens: number; outputTokens: number }

/** A note can be written only with a key for the Claude API in the server's environment. */
export const noteAvailable = () => !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);

export class NoteError extends Error {}

/** What Claude is given: the plan's summary, the eight largest bid days and up to five days off. */
export function noteSummary(r: PlanResult, lock: { hash: string; at: string }, mode: PlanInputs['mode']) {
  const largest = [...r.days].sort((a, b) => b.bidMwh - a.bidMwh).slice(0, 8), off = r.days.filter((d) => d.kind === 'off').slice(0, 5);
  // each bucket's tariff and prices over the month's blocks, so the note can say why the IEX sits where it does
  const avg = (v: number[], d = 2) => (v.length ? Math.round((v.reduce((a, x) => a + x, 0) / v.length) * 10 ** d) / 10 ** d : null);
  const prices = r.buckets.map(({ bucket }) => {
    const all = r.blocks.filter((x) => x.bucket === bucket), bid = all.filter((x) => x.mw > 0);
    return { bucket, grid_tariff_avoided_rs_per_kwh: avg(all.map((x) => x.avoided)), forecast_price_p50_rs_per_kwh: avg(all.flatMap((x) => (x.p50 == null ? [] : [x.p50]))),
      landed_cost_where_bid_rs_per_kwh: avg(bid.flatMap((x) => (x.landed == null ? [] : [x.landed]))), blocks_with_a_bid: bid.length, blocks: all.length };
  });
  return {
    plant: r.plant, plant_name: r.plantName, month: r.month, season_choice: r.season, locked: lock, level_source: mode,
    totals: r.totals, limits: r.limits, settings: r.settings, price_model: r.priceSource, tod_buckets: r.buckets, tod_bucket_prices: prices, settlement: r.settlement,
    flags: r.flags, largest_bid_days_and_days_off: [...largest, ...off.filter((d) => !largest.includes(d))], assumptions: r.notes,
  };
}

export async function writeNote(summary: ReturnType<typeof noteSummary>): Promise<Pick<StrategyNote, 'text' | 'model' | 'inputTokens' | 'outputTokens'>> {
  if (!noteAvailable()) throw new NoteError('The strategy note needs ANTHROPIC_API_KEY in the server’s settings.');
  const client = new Anthropic({ timeout: 110_000, maxRetries: 1 });
  let r;
  try {
    r = await client.beta.messages.create({
      model: NOTE_MODEL, max_tokens: 4000, thinking: { type: 'adaptive' }, output_config: { effort: 'medium' },
      // if the request is declined, the API retries it on another model by itself
      fallbacks: 'default', betas: ['server-side-fallback-2026-07-01'],
      system: SYSTEM, messages: [{ role: 'user', content: `Plan summary (JSON):\n${JSON.stringify(summary)}\n\nWrite the strategy note.` }],
    });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) throw new NoteError('The Claude API refused the key in ANTHROPIC_API_KEY. Check it in the server’s settings.');
    if (e instanceof Anthropic.RateLimitError) throw new NoteError('The Claude API is busy. Try again in a minute.');
    if (e instanceof Anthropic.APIConnectionError) throw new NoteError('Could not reach the Claude API. Try again.');
    if (e instanceof Anthropic.APIError) throw new NoteError(`The Claude API returned an error (${e.status ?? 'no status'}). Try again.`);
    throw e;
  }
  if (r.stop_reason === 'refusal') throw new NoteError('The Claude API declined to write this note.');
  const text = r.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n').trim();
  if (!text) throw new NoteError('The Claude API sent back an empty note. Try again.');
  return { text, model: r.model, inputTokens: r.usage.input_tokens, outputTokens: r.usage.output_tokens };
}
