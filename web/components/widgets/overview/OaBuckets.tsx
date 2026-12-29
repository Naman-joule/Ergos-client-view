import { useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { inr, rupees } from '@/lib/format';
import type { OaBucket, OaBucketTotal, OaCostsIn, OaSources } from '@/lib/oa-buckets';
import { oaBucketCost } from '@/lib/oa-buckets';

const mwh = (kwh: number) => inr(kwh / 1000, 2);
const pct = (share: number | null) => (share == null ? '—' : `${Math.round(share * 100)}%`);
const EPS = 0.5;

// Geometry, px. Upper buckets and lower consumption buckets share the exact same scale (0 to capMwh, BOX_H px),
// so a given MWh has the identical height and tick lines in both rows.
const BOX_H = 160, GAP = 64;

/** Nice round ticks from 0 up to a ceiling >= maxMwh, so the top rim of both buckets lands on the top tick. */
function niceAxis(maxMwh: number, heightPx: number): { ticks: number[]; capMwh: number } {
  const safeMax = Math.max(1, maxMwh);
  const maxIntervals = Math.max(3, Math.floor(heightPx / 34));
  const raw = safeMax / maxIntervals;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((x) => x >= raw)!;
  const top = Math.max(step, Math.ceil((safeMax - 1e-9) / step) * step);
  const ticks: number[] = [];
  for (let i = 0; i * step <= top + 1e-9; i++) ticks.push(Math.round(i * step * 1000) / 1000);
  return { ticks, capMwh: ticks[ticks.length - 1]! };
}

/**
 * Per DISCOM ToD window, top to bottom: a bucket storing the OA month's IEX and solar for the window, the pipes out
 * of it, and the window's bar in the consumption graph, which they fill. Solid colour in the bucket is what's left in
 * it; the hatched part above is what has gone down the pipes. Each pipe runs down to its own part of the bar (IEX at the base, then solar), width by the power it
 * carried; the grid covers the rest of the bar. A grey pipe is a source the window stored but didn't draw on.
 * Only the sources the plant has are drawn: a solar-only plant has no IEX parts, and an IEX-only plant no solar parts.
 */
export function OaBuckets({ buckets, total, partial, source, oaLabel, monthText, scale, timeline, sources, back, costs, bankFrom, bankTo, plantShares, hideLapsed }: {
  buckets: OaBucket[]; total: OaBucketTotal; partial: boolean; source: 'bill' | 'meter' | 'forecast'; oaLabel: string; monthText: string;
  /** the plant's scale across all months (see loadOaScale): the same height for the same energy in every month */
  scale?: { storedKwh: number; demandKwh: number } | null;
  /** shown right under the bucket and consumption graph (the day slider) */
  timeline?: ReactNode;
  /** the sources the plant has over all its months (oaSources): a plant with only one shows only that one; with
   *  neither known, both are shown */
  sources?: OaSources | null;
  /** the timeline moved back in time: the pipes run the other way */
  back?: boolean;
  /** the month's realised figures: each window's IEX, solar and grid averages per unit, shown under its left figures */
  costs?: OaCostsIn | null;
  /** solar banking: the month the banked solar came from, and the month this month's surplus is banked into
   *  (e.g. "November", "January"); none for a plant without solar */
  bankFrom?: string | null;
  bankTo?: string | null;
  /** the group view: each window's plants (by label, "Other" for periods in no window), with what lapsed and the solar
   *  left, listed under the window's figures */
  plantShares?: Record<string, { name: string; overCapKwh: number; solarLeftKwh: number }[]> | null;
  /** leave out the OA over the OA month's use (lapsed): the bucket, its figures and the legend (the group view) */
  hideLapsed?: boolean;
}) {
  const sharesOf = (b: OaBucket, k: 'overCapKwh' | 'solarLeftKwh') => (plantShares?.[b.tod === 0 ? 'Other' : b.label] ?? [])
    .filter((x) => x[k] > EPS).sort((x, y) => y[k] - x[k]);
  const plantRows = (b: OaBucket, k: 'overCapKwh' | 'solarLeftKwh') => sharesOf(b, k).map((x) => (
    <div key={`${k}-${x.name}`} className="ecv-ov-bk__plant"><dt>{x.name}</dt><dd>{withUnit(x[k])}</dd></div>));
  const showIex = sources ? sources.iex || !sources.solar : true;
  const showSolar = sources ? sources.solar || !sources.iex : true;
  // banked solar: last month's surplus, used after IEX and before this month's solar
  const showBank = showSolar && buckets.some((b) => b.bankKwh > EPS);
  const showBankOut = showSolar && !!bankTo && buckets.some((b) => b.bankOutKwh > EPS);
  // the DISCOM's rules: OA over a window's OA-month consumption lapses; a window's surplus is credited to the others
  const showOver = !hideLapsed && buckets.some((b) => b.overCapKwh > EPS);
  // a window's IEX and solar used, with what other windows credited to it (lib/oa-buckets.ts moveSurplus)
  const iexIn = (b: OaBucket) => b.iexUsedKwh + b.movedInIexKwh;
  const solarIn = (b: OaBucket) => b.solarUsedKwh + b.movedInSolarKwh;
  const unit = source === 'bill' ? 'MVAh' : 'MWh';
  const withUnit = (kwh: number) => `${mwh(kwh)} ${unit}`;
  // the costs are per unit of energy as the bill or meter counts it: kVAh on a bill, kWh on the meter
  const rateUnit = source === 'bill' ? 'kVAh' : 'kWh';
  const perUnit = (rs: number | null) => (rs == null ? '—' : `₹${inr(rs, 2)}/${rateUnit}`);
  // the calculation behind a left segment, shown on hover: the energy left in it, at the window's average price
  const [tip, setTip] = useState<{ title: string; rows: string[]; x: number; y: number; flip: boolean } | null>(null);
  const calc = (name: string, kwh: number, price: number | null) => (price == null
    ? { title: `${name} left`, rows: [`${inr(kwh, 0)} ${rateUnit}`, 'No price for this window yet'] }
    : { title: `${name} left`, rows: [`${inr(kwh, 0)} ${rateUnit} × ${perUnit(price)}`, `= ${rupees(kwh * price)}`] });
  const showTip = (e: ReactMouseEvent<HTMLElement>, c: { title: string; rows: string[] }) => {
    const r = e.currentTarget.getBoundingClientRect();
    const flip = r.right + 268 > window.innerWidth;
    setTip({ ...c, x: flip ? r.left - 8 : r.right + 8, y: r.top + r.height / 2, flip });
  };
  const leftWord = partial ? 'Not used yet' : 'Left unused';
  const maxStored = Math.max(1, scale?.storedKwh ?? 0, ...buckets.map((b) => b.deliveredKwh));
  const maxDemand = Math.max(1, scale?.demandKwh ?? 0, ...buckets.map((b) => b.demandKwh));
  const maxUsed = Math.max(1, ...buckets.map((b) => Math.max(b.iexUsedKwh, b.bankUsedKwh, b.solarUsedKwh)));

  // Upper and lower buckets share one identical scale from 0 to capMwh, aligned with the tick lines.
  const { ticks, capMwh } = niceAxis(Math.max(maxStored, maxDemand) / 1000, BOX_H);
  const k = BOX_H / (capMwh * 1000);
  const px = (kwh: number) => Math.round(kwh * k * 10) / 10;
  const bucketH = BOX_H;
  const graphH = BOX_H;
  // the amount left, written on its own part of the bucket when the part is tall enough (it's above the bucket too)
  const chip = (name: string, kwh: number) => (px(kwh) >= 18
    ? <span className="ecv-ov-bk__chip"><span>{name} </span>{withUnit(kwh)}</span> : null);
  // the energy in a consumption segment, written in it when the segment is tall enough (as the ToD view does)
  const segVal = (kwh: number) => (px(kwh) >= 16 ? <span className="ecv-ov-bk__segval">{inr(kwh / 1000, 1)} {unit}</span> : null);
  const lane = (v: number) => (v > EPS ? 3 + 7 * (v / maxUsed) : 0);
  const exhausted = buckets.some((b) => (showIex && b.iexKwh > EPS && b.iexLeftKwh <= EPS) || (showSolar && b.solarKwh > EPS && b.solarLeftKwh <= EPS)
    || (showBank && b.bankKwh > EPS && b.bankLeftKwh <= EPS));
  const idle = buckets.some((b) => (showIex && b.iexKwh > EPS && b.iexUsedKwh <= EPS) || (showSolar && b.solarKwh > EPS && b.solarUsedKwh <= EPS)
    || (showBank && b.bankKwh > EPS && b.bankUsedKwh <= EPS));
  const bankLeftTip = (kwh: number) => ({ title: 'Banked solar left', rows: [`${inr(kwh, 0)} ${rateUnit}`, partial ? 'Lapses if not used by the month’s end' : 'Lapsed: banked solar is not banked again'] });
  const step = ticks.length > 1 ? ticks[1]! - ticks[0]! : 0;
  const tickText = (t: number) => inr(t, step > 0 && step < 1 ? 2 : 0);

  return (
    <div className={`ecv-ov-bk${back ? ' ecv-ov-bk--back' : ''}`} style={{ '--n': buckets.length, '--bucket': `${bucketH}px`, '--gap': `${GAP}px`, '--graph': `${graphH}px` } as CSSProperties}>
      <div className="ecv-ov-bk__stage">
        <div className="ecv-ov-bk__stage-in">
          <div className="ecv-ov-bk__row">
            {buckets.map((b) => {
              return (
                <div key={b.tod} className="ecv-ov-bk__head">
                  <b>{b.label}</b>
                  <span>{b.name ?? (b.tod === 0 ? 'Periods in no window' : `TOD-${b.tod}`)}</span>
                  <span><b>{withUnit(b.deliveredKwh)}</b> stored</span>
                  <dl className="ecv-ov-bk__remain">
                    {showIex && b.iexKwh > EPS ? <div><dt><i className="ecv-ov-bk__dot ecv-ov-sw--iex" />IEX left</dt><dd>{withUnit(b.iexLeftKwh)}</dd></div> : null}
                    {showBank && b.bankKwh > EPS ? <div><dt><i className="ecv-ov-bk__dot ecv-ov-sw--bank" />Banked left</dt><dd>{withUnit(b.bankLeftKwh)}</dd></div> : null}
                    {showSolar && b.solarKwh > EPS ? <div><dt><i className="ecv-ov-bk__dot ecv-ov-sw--solar" />Solar left</dt><dd>{withUnit(b.solarLeftKwh)}</dd></div> : null}
                  </dl>
                </div>
              );
            })}
          </div>

          <div className="ecv-ov-bk__plot">
            <span className="ecv-ov-bk__axis ecv-ov-bk__axis--bucket"><b>OA stored</b>{oaLabel} · {unit}</span>
            <span className="ecv-ov-bk__axis ecv-ov-bk__axis--graph"><b>Consumption</b>{unit}</span>
            {ticks.map((t) => (
              <i key={`b-${t}`} className={`ecv-ov-bk__tick${t === 0 ? ' ecv-ov-bk__tick--base' : ''}`}
                style={{ bottom: graphH + 2 + GAP + 2 + px(t * 1000) }}><span>{tickText(t)}</span></i>
            ))}
            {ticks.map((t) => (
              <i key={`g-${t}`} className={`ecv-ov-bk__tick${t === 0 ? ' ecv-ov-bk__tick--base' : ''}`}
                style={{ bottom: 2 + px(t * 1000) }}><span>{tickText(t)}</span></i>
            ))}
            <div className="ecv-ov-bk__row ecv-ov-bk__cols">
              {buckets.map((b) => {
                const bc = costs ? oaBucketCost(costs, b.periods, { iex: b.iexKwh, solar: b.solarKwh }) : null;
                const pipes = ([
                  { key: 'iex', on: showIex, stored: b.iexKwh, used: b.iexUsedKwh, left: b.iexLeftKwh, to: iexIn(b) },
                  { key: 'bank', on: showBank, stored: b.bankKwh, used: b.bankUsedKwh, left: b.bankLeftKwh, to: iexIn(b) + b.bankUsedKwh },
                  { key: 'solar', on: showSolar, stored: b.solarKwh, used: b.solarUsedKwh, left: b.solarLeftKwh, to: b.usedKwh },
                ] as const).filter((p) => p.on && p.stored > EPS);
                const pipeX = pipes.length === 1 ? [0] : pipes.length === 2 ? [-11, 11] : [-16, 0, 16];
                return (
                  <div key={b.tod} className="ecv-ov-bk__col" style={{ '--i': buckets.indexOf(b) } as CSSProperties}>
                    <div className="ecv-ov-bk__bucket" role="img"
                      aria-label={`${b.label} bucket: ${[
                        showIex ? `${withUnit(b.iexKwh)} IEX` : null,
                        showSolar ? `${withUnit(b.solarKwh)} solar` : null,
                        showBank && b.bankKwh > EPS ? `${withUnit(b.bankKwh)} banked solar` : null,
                      ].filter(Boolean).join(' and ')} stored from ${oaLabel}; ${withUnit(b.usedKwh)} used; left: ${[
                        showIex ? `IEX ${withUnit(b.iexLeftKwh)}` : null,
                        showBank && b.bankKwh > EPS ? `banked ${withUnit(b.bankLeftKwh)}` : null,
                        showSolar ? `solar ${withUnit(b.solarLeftKwh)}` : null,
                      ].filter(Boolean).join(', ')}`}>
                      {showIex ? <span className="ecv-ov-bk__l ecv-ov-bk__l--iex" style={{ height: px(b.iexLeftKwh) }} onMouseEnter={(e) => showTip(e, calc('IEX', b.iexLeftKwh, bc?.iex ?? null))} onMouseLeave={() => setTip(null)}>{chip('IEX', b.iexLeftKwh)}</span> : null}
                      {showBank ? <span className="ecv-ov-bk__l ecv-ov-bk__l--bank" style={{ height: px(b.bankLeftKwh) }} onMouseEnter={(e) => showTip(e, bankLeftTip(b.bankLeftKwh))} onMouseLeave={() => setTip(null)}>{chip('Banked', b.bankLeftKwh)}</span> : null}
                      {showSolar ? <span className="ecv-ov-bk__l ecv-ov-bk__l--solar" style={{ height: px(b.solarLeftKwh) }} onMouseEnter={(e) => showTip(e, calc('Solar', b.solarLeftKwh, bc?.solar ?? null))} onMouseLeave={() => setTip(null)}>{chip('Solar', b.solarLeftKwh)}</span> : null}
                      {/* used: in this window, or credited to another window that drew on the grid (as the source it is) */}
                      {showIex ? <span className="ecv-ov-bk__l ecv-ov-bk__l--iex-used" style={{ height: px(b.iexUsedKwh + b.movedOutIexKwh) }} /> : null}
                      {showBank ? <span className="ecv-ov-bk__l ecv-ov-bk__l--bank-used" style={{ height: px(b.bankUsedKwh) }} /> : null}
                      {showSolar ? <span className="ecv-ov-bk__l ecv-ov-bk__l--solar-used" style={{ height: px(b.solarUsedKwh + b.movedOutKwh - b.movedOutIexKwh) }} /> : null}
                      {showOver ? <span className="ecv-ov-bk__l ecv-ov-bk__l--over" style={{ height: px(b.overCapKwh) }}
                        onMouseEnter={(e) => showTip(e, { title: `Over ${oaLabel} consumption`, rows: [`${inr(b.overCapKwh, 0)} ${rateUnit} lapsed`,
                          ...(plantShares ? sharesOf(b, 'overCapKwh').map((x) => `${x.name}: ${withUnit(x.overCapKwh)}`)
                            : [b.capKwh != null ? `The DISCOM adjusts at most the window’s ${oaLabel} consumption, ${inr(b.capKwh, 0)} ${rateUnit}` : 'The bill’s extra purchased OA: not adjusted'])] })}
                        onMouseLeave={() => setTip(null)}>{chip('Lapsed', b.overCapKwh)}</span> : null}
                      {b.deliveredKwh > EPS && b.leftKwh <= EPS ? <span className="ecv-ov-bk__chip ecv-ov-bk__chip--empty">All used</span> : null}
                    </div>
                    {/* the graph's box: the same size and outline as the bucket above it, so the two read as one size */}
                    <span aria-hidden="true" className="ecv-ov-bk__gbox" />
                    <div className="ecv-ov-bk__bar" role="img"
                      aria-label={`${b.label} consumption in ${monthText}: ${withUnit(b.demandKwh)}, from ${[
                        showIex ? `IEX ${withUnit(iexIn(b))}` : null,
                        showBank ? `banked solar ${withUnit(b.bankUsedKwh)}` : null,
                        showSolar ? `solar ${withUnit(solarIn(b))}` : null,
                      ].filter(Boolean).join(', ')} and grid ${withUnit(b.gridKwh)}`}>
                      {showIex ? <span className="ecv-ov-bk__l ecv-ov-bk__l--iex" style={{ height: px(iexIn(b)) }}>{segVal(iexIn(b))}</span> : null}
                      {showBank ? <span className="ecv-ov-bk__l ecv-ov-bk__l--bank" style={{ height: px(b.bankUsedKwh) }}>{segVal(b.bankUsedKwh)}</span> : null}
                      {showSolar ? <span className="ecv-ov-bk__l ecv-ov-bk__l--solar" style={{ height: px(solarIn(b)) }}>{segVal(solarIn(b))}</span> : null}
                      <span className="ecv-ov-bk__l ecv-ov-bk__l--grid" style={{ height: px(b.gridKwh) }}>{segVal(b.gridKwh)}</span>
                    </div>
                    {/* the total on top of the bar, with the dotted line at it (the ToD view's demand line) */}
                    {b.demandKwh > EPS ? <>
                      <span aria-hidden="true" className="ecv-ov-bk__capline" style={{ bottom: 2 + px(b.demandKwh) }} />
                      <span className="ecv-ov-bk__tot" style={{ bottom: 2 + px(b.demandKwh) + 4 }}>{inr(b.demandKwh / 1000, 1)} {unit}</span>
                    </> : null}
                    {pipes.map((p, i) => (
                      <span key={p.key} aria-hidden="true"
                        className={`ecv-ov-bk__pipe ecv-ov-bk__pipe--${p.key}${p.left <= EPS || p.used <= EPS ? ' ecv-ov-bk__pipe--stopped' : ''}`}
                        style={{
                          '--x': `${pipeX[i] ?? 0}px`, '--w': `${lane(p.used)}px`,
                          bottom: 2 + (p.used > EPS ? px(p.to) : px(b.demandKwh))
                        } as CSSProperties}><i /></span>
                    ))}
                  </div>
                );
              })}
            </div>
          </div>

          {/* the windows' times and names along the bottom of the graph, as the ToD view labels its periods */}
          <div className="ecv-ov-bk__row ecv-ov-bk__xaxis">
            {buckets.map((b) => (
              <div key={b.tod} className="ecv-ov-bk__xt"><span>{b.label}</span>{b.name ? <b>{b.name}</b> : null}</div>
            ))}
          </div>
        </div>
      </div>

      {tip ? createPortal(
        <div className="ecv-ov-bk__tip" role="tooltip"
          style={{ top: tip.y, left: tip.x, transform: tip.flip ? 'translate(-100%, -50%)' : 'translateY(-50%)' }}>
          <b>{tip.title}</b>
          {tip.rows.map((row) => <span key={row}>{row}</span>)}
        </div>, document.body) : null}

      {timeline}

      <div className="ecv-ov-bk__row ecv-ov-bk__row--caps">
        {buckets.map((b) => {
          const iexCode = showIex ? 'A' : null;
          const solarCode = showSolar ? (showIex ? 'B' : 'A') : null;
          const bankCode = showBank && solarCode ? `${solarCode}′` : null;
          const gridCode = showIex && showSolar ? 'C' : 'B';
          const codes = [iexCode, bankCode, solarCode, gridCode].filter(Boolean).join('+');
          const sumKwh = (showIex ? iexIn(b) : 0) + (showBank ? b.bankUsedKwh : 0) + (showSolar ? solarIn(b) : 0) + b.gridKwh;
          // surplus another window credited here counts as the IEX or solar it is (named on hover)
          const fromOthers = (kwh: number) => (kwh > EPS ? `incl. ${withUnit(kwh)} credited from other windows at the ToD rates` : undefined);
          // the window's average price per unit, written beside the energy it prices
          const bc = costs ? oaBucketCost(costs, b.periods, { iex: b.iexKwh, solar: b.solarKwh }) : null;
          const price = (rs: number | null) => (rs == null ? null : <dd className="ecv-ov-bk__price">{perUnit(rs)}</dd>);
          return (
            <div key={b.tod} className="ecv-ov-bk__cap">
              <b>{b.label}</b>
              <span className="ecv-ov-bk__cover"><b>{pct(b.demandKwh > 0 ? b.usedKwh / b.demandKwh : null)}</b> from OA</span>
              <dl>
                <div><dt>Consumption</dt><dd>{withUnit(b.demandKwh)}</dd></div>
                {showIex ? <div title={fromOthers(b.movedInIexKwh)}><dt><i className="ecv-ov-bk__dot ecv-ov-sw--iex" />IEX ({iexCode})</dt><dd>{withUnit(iexIn(b))}</dd>{price(bc?.iex ?? null)}</div> : null}
                {showBank ? <div><dt><i className="ecv-ov-bk__dot ecv-ov-sw--bank" />Banked ({bankCode})</dt><dd>{withUnit(b.bankUsedKwh)}</dd></div> : null}
                {showSolar ? <div title={fromOthers(b.movedInSolarKwh)}><dt><i className="ecv-ov-bk__dot ecv-ov-sw--solar" />Solar ({solarCode})</dt><dd>{withUnit(solarIn(b))}</dd>{price(bc?.solar ?? null)}</div> : null}
                <div><dt><i className="ecv-ov-bk__dot ecv-ov-sw--grid" />Grid ({gridCode})</dt><dd>{withUnit(b.gridKwh)}</dd>{price(bc?.grid ?? null)}</div>
                {b.carriedKwh > EPS ? <div><dt>Carried in</dt><dd>{withUnit(b.carriedKwh)}</dd></div> : null}
                <div className="ecv-ov-bk__cap-total"><dt>Total ({codes})</dt><dd>{withUnit(sumKwh)}</dd></div>
                {showOver && b.overCapKwh > EPS
                  ? <div className="ecv-ov-bk__cap-bank" title={`OA over the window's ${oaLabel} consumption${b.capKwh != null ? ` (${withUnit(b.capKwh)})` : ''}: the bill's extra purchased OA, not adjusted`}>
                    <dt>Over {oaLabel} use</dt><dd>{withUnit(b.overCapKwh)}</dd></div> : null}
                {showOver && b.overCapKwh > EPS && plantShares ? plantRows(b, 'overCapKwh') : null}
                {plantShares && showSolar && b.solarLeftKwh > EPS
                  ? <div className="ecv-ov-bk__cap-bank"><dt>Solar left</dt><dd>{withUnit(b.solarLeftKwh)}</dd></div> : null}
                {plantShares && showSolar && b.solarLeftKwh > EPS ? plantRows(b, 'solarLeftKwh') : null}
                {b.movedOutKwh > EPS
                  ? <div className="ecv-ov-bk__cap-bank" title="This window's surplus, credited to windows that drew on the grid (value for value at their ToD rates)">
                    <dt>Moved out</dt><dd>{withUnit(b.movedOutKwh)}</dd></div> : null}
                {showBankOut && b.bankOutKwh > EPS
                  ? <div className="ecv-ov-bk__cap-bank ecv-ov-bk__cap-bank--out" title={`This window's solar left × 92%, banked into ${bankTo}${partial ? ' (so far)' : ''}`}>
                    <dt>{partial ? 'To bank' : 'Banks out'}</dt><dd>{withUnit(b.bankOutKwh)}</dd></div> : null}
              </dl>
            </div>
          );
        })}
      </div>

      <div className="eg-legend ecv-ov-legend">
        {showIex ? <span><i className="eg-swatch ecv-ov-sw--iex" />IEX</span> : null}
        {showSolar ? <span><i className="eg-swatch ecv-ov-sw--solar" />Solar</span> : null}
        <span><i className="eg-swatch ecv-ov-sw--grid" />Grid</span>
        {showIex ? <span><i className="eg-swatch ecv-ov-bk__l--iex-used" />IEX used from the bucket</span> : null}
        {showSolar && total.solarKwh > EPS ? <span><i className="eg-swatch ecv-ov-bk__l--solar-used" />Solar used from the bucket</span> : null}
        {showOver ? <span><i className="eg-swatch ecv-ov-bk__l--over" />Over the {oaLabel} consumption: lapses</span> : null}
        {showBank ? <span><i className="eg-swatch ecv-ov-sw--bank" />Banked solar{bankFrom ? ` from ${bankFrom}` : ''} (after 8% loss)</span> : null}
        {idle || exhausted ? <span><i className="eg-swatch ecv-ov-bk__sw--case" />Grey pipe: OA unit exhausted</span> : null}
      </div>

    </div>
  );
}
