import type { CSSProperties, ReactNode } from 'react';
import { inr } from '@/lib/format';
import type { OaBucket, OaBucketTotal, OaSources } from '@/lib/oa-buckets';

const mwh = (kwh: number) => inr(kwh / 1000, 2);
const pct = (share: number | null) => (share == null ? '—' : `${Math.round(share * 100)}%`);
const EPS = 0.5;

// Geometry, px. Buckets and bars share one scale (px per kWh), so a height means the same energy in both; the two
// panels split PLOT_H by what they have to show, and neither gets shorter than MIN_H.
const PLOT_H = 200, MIN_H = 70, GAP = 36, HEAD = 10;

/** Axis ticks from 0 up to `max` (in MWh or MVAh), on a 1/2/5 step. */
function ticksTo(max: number, px: number): number[] {
  const raw = max / Math.max(3, Math.floor(px / 44));
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((x) => x >= raw)!;
  const out: number[] = [];
  for (let i = 0; i * step <= max * 1.0001; i++) out.push(i * step);
  return out;
}

/**
 * Per DISCOM ToD window, top to bottom: a bucket storing the OA month's IEX and solar for the window, the pipes out
 * of it, and the window's bar in the consumption graph, which they fill. Solid colour in the bucket is what's left in
 * it; the hatched part above is what has gone down the pipes. Each pipe runs down to its own part of the bar (IEX at the base, then solar), width by the power it
 * carried; the grid covers the rest of the bar. A grey pipe is a source the window stored but didn't draw on.
 * Only the sources the plant has are drawn: a solar-only plant has no IEX parts, and an IEX-only plant no solar parts.
 */
export function OaBuckets({ buckets, total, partial, source, oaLabel, monthText, scale, timeline, sources, back }: {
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
}) {
  const showIex = sources ? sources.iex || !sources.solar : true;
  const showSolar = sources ? sources.solar || !sources.iex : true;
  const unit = source === 'bill' ? 'MVAh' : 'MWh';
  const withUnit = (kwh: number) => `${mwh(kwh)} ${unit}`;
  const leftWord = partial ? 'Not used yet' : 'Left unused';
  const maxStored = Math.max(1, scale?.storedKwh ?? 0, ...buckets.map((b) => b.deliveredKwh));
  const maxDemand = Math.max(1, scale?.demandKwh ?? 0, ...buckets.map((b) => b.demandKwh));
  const maxUsed = Math.max(1, ...buckets.map((b) => Math.max(b.iexUsedKwh, b.solarUsedKwh)));
  // one scale for both: the larger of the biggest stored and the biggest consumption fills half the plot
  const k = PLOT_H / 2 / Math.max(maxStored, maxDemand);
  const px = (kwh: number) => Math.round(kwh * k * 10) / 10;
  // the bucket and the consumption graph are the same size: each is as tall as the taller of the two needs
  const boxH = Math.max(MIN_H, Math.round(px(maxStored)) + HEAD, Math.round(px(maxDemand)) + HEAD);
  const bucketH = boxH;
  const graphH = boxH;
  // the amount left, written on its own part of the bucket when the part is tall enough (it's above the bucket too)
  const chip = (name: string, kwh: number) => (px(kwh) >= 18
    ? <span className="ecv-ov-bk__chip"><span>{name} </span>{withUnit(kwh)}</span> : null);
  // the energy in a consumption segment, written in it when the segment is tall enough (as the ToD view does)
  const segVal = (kwh: number) => (px(kwh) >= 16 ? <span className="ecv-ov-bk__segval">{inr(kwh / 1000, 1)} {unit}</span> : null);
  const lane = (v: number) => (v > EPS ? 3 + 7 * (v / maxUsed) : 0);
  const idle = buckets.some((b) => (showIex && b.iexKwh > EPS && b.iexUsedKwh <= EPS) || (showSolar && b.solarKwh > EPS && b.solarUsedKwh <= EPS));
  const ticks = ticksTo(maxDemand / 1000, px(maxDemand));
  const tickText = (t: number) => inr(t, ticks.length > 1 && ticks[1]! < 1 ? 2 : 0);

  return (
    <div className={`ecv-ov-bk${back ? ' ecv-ov-bk--back' : ''}`} style={{ '--n': buckets.length, '--bucket': `${bucketH}px`, '--gap': `${GAP}px`, '--graph': `${graphH}px` } as CSSProperties}>
      <div className="ecv-ov-bk__stage">
        <div className="ecv-ov-bk__stage-in">
          <div className="ecv-ov-bk__row">
            {buckets.map((b) => (
              <div key={b.tod} className="ecv-ov-bk__head">
                <b>{b.label}</b>
                <span>{b.name ?? (b.tod === 0 ? 'Periods in no window' : `TOD-${b.tod}`)}</span>
                <span><b>{withUnit(b.deliveredKwh)}</b> stored</span>
                <dl className="ecv-ov-bk__remain">
                  {showIex && b.iexKwh > EPS ? <div><dt><i className="ecv-ov-bk__dot ecv-ov-sw--iex" />IEX left</dt><dd>{withUnit(b.iexLeftKwh)}</dd></div> : null}
                  {showSolar && b.solarKwh > EPS ? <div><dt><i className="ecv-ov-bk__dot ecv-ov-sw--solar" />Solar left</dt><dd>{withUnit(b.solarLeftKwh)}</dd></div> : null}
                </dl>
              </div>
            ))}
          </div>

          <div className="ecv-ov-bk__plot">
            <span className="ecv-ov-bk__axis ecv-ov-bk__axis--bucket"><b>OA stored</b>{oaLabel} · {unit}</span>
            <span className="ecv-ov-bk__axis ecv-ov-bk__axis--graph"><b>Consumption</b>{unit}</span>
            {ticks.map((t) => (
              <i key={t} className={`ecv-ov-bk__tick${t === 0 ? ' ecv-ov-bk__tick--base' : ''}`} style={{ bottom: px(t * 1000) }}><span>{tickText(t)}</span></i>
            ))}
            <div className="ecv-ov-bk__row ecv-ov-bk__cols">
              {buckets.map((b) => {
                const pipes = ([
                  { key: 'iex', on: showIex, stored: b.iexKwh, used: b.iexUsedKwh, to: b.iexUsedKwh },
                  { key: 'solar', on: showSolar, stored: b.solarKwh, used: b.solarUsedKwh, to: b.usedKwh },
                ] as const).filter((p) => p.on && p.stored > EPS);
                return (
                  <div key={b.tod} className="ecv-ov-bk__col" style={{ '--i': buckets.indexOf(b) } as CSSProperties}>
                    <div className="ecv-ov-bk__bucket" role="img"
                      aria-label={`${b.label} bucket: ${[
                        showIex ? `${withUnit(b.iexKwh)} IEX` : null,
                        showSolar ? `${withUnit(b.solarKwh)} solar` : null,
                      ].filter(Boolean).join(' and ')} stored from ${oaLabel}; ${withUnit(b.usedKwh)} used; left: ${[
                        showIex ? `IEX ${withUnit(b.iexLeftKwh)}` : null,
                        showSolar ? `solar ${withUnit(b.solarLeftKwh)}` : null,
                      ].filter(Boolean).join(', ')}`}>
                      {showIex ? <span className="ecv-ov-bk__l ecv-ov-bk__l--iex" style={{ height: px(b.iexLeftKwh) }}>{chip('IEX', b.iexLeftKwh)}</span> : null}
                      {showSolar ? <span className="ecv-ov-bk__l ecv-ov-bk__l--solar" style={{ height: px(b.solarLeftKwh) }}>{chip('Solar', b.solarLeftKwh)}</span> : null}
                      {showIex ? <span className="ecv-ov-bk__l ecv-ov-bk__l--iex-used" style={{ height: px(b.iexUsedKwh) }} /> : null}
                      {showSolar ? <span className="ecv-ov-bk__l ecv-ov-bk__l--solar-used" style={{ height: px(b.solarUsedKwh) }} /> : null}
                      {b.deliveredKwh > EPS && b.leftKwh <= EPS ? <span className="ecv-ov-bk__chip ecv-ov-bk__chip--empty">All used</span> : null}
                    </div>
                    {/* the graph's box: the same size and outline as the bucket above it, so the two read as one size */}
                    <span aria-hidden="true" className="ecv-ov-bk__gbox" />
                    <div className="ecv-ov-bk__bar" role="img"
                      aria-label={`${b.label} consumption in ${monthText}: ${withUnit(b.demandKwh)}, from ${[
                        showIex ? `IEX ${withUnit(b.iexUsedKwh)}` : null,
                        showSolar ? `solar ${withUnit(b.solarUsedKwh)}` : null,
                      ].filter(Boolean).join(', ')} and grid ${withUnit(b.gridKwh)}`}>
                      {showIex ? <span className="ecv-ov-bk__l ecv-ov-bk__l--iex" style={{ height: px(b.iexUsedKwh) }}>{segVal(b.iexUsedKwh)}</span> : null}
                      {showSolar ? <span className="ecv-ov-bk__l ecv-ov-bk__l--solar" style={{ height: px(b.solarUsedKwh) }}>{segVal(b.solarUsedKwh)}</span> : null}
                      <span className="ecv-ov-bk__l ecv-ov-bk__l--grid" style={{ height: px(b.gridKwh) }}>{segVal(b.gridKwh)}</span>
                    </div>
                    {/* the total on top of the bar, with the dotted line at it (the ToD view's demand line) */}
                    {b.demandKwh > EPS ? <>
                      <span aria-hidden="true" className="ecv-ov-bk__capline" style={{ bottom: px(b.demandKwh) }} />
                      <span className="ecv-ov-bk__tot" style={{ bottom: px(b.demandKwh) + 4 }}>{inr(b.demandKwh / 1000, 1)} {unit}</span>
                    </> : null}
                    {pipes.map((p, i) => (
                      <span key={p.key} aria-hidden="true" className={`ecv-ov-bk__pipe ecv-ov-bk__pipe--${p.key}`}
                        style={{
                          '--x': `${pipes.length === 1 ? 0 : i === 0 ? -11 : 11}px`, '--w': `${lane(p.used)}px`,
                          bottom: p.used > EPS ? px(p.to) : px(b.demandKwh)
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

      {timeline}

      <div className="ecv-ov-bk__row ecv-ov-bk__row--caps">
        {buckets.map((b) => (
          <div key={b.tod} className="ecv-ov-bk__cap">
            <b>{b.label}</b>
            <span className="ecv-ov-bk__cover"><b>{pct(b.demandKwh > 0 ? b.usedKwh / b.demandKwh : null)}</b> from OA</span>
            <dl>
              <div><dt>Consumption</dt><dd>{withUnit(b.demandKwh)}</dd></div>
              {showIex ? <div><dt><i className="ecv-ov-bk__dot ecv-ov-sw--iex" />IEX</dt><dd>{withUnit(b.iexUsedKwh)}</dd></div> : null}
              {showSolar ? <div><dt><i className="ecv-ov-bk__dot ecv-ov-sw--solar" />Solar</dt><dd>{withUnit(b.solarUsedKwh)}</dd></div> : null}
              <div><dt><i className="ecv-ov-bk__dot ecv-ov-sw--grid" />Grid</dt><dd>{withUnit(b.gridKwh)}</dd></div>
              {b.carriedKwh > EPS ? <div><dt>Carried in</dt><dd>{withUnit(b.carriedKwh)}</dd></div> : null}
            </dl>
          </div>
        ))}
      </div>

      <div className="ecv-ov-bk__sum">
        <div className="ecv-table-wrap">
          <table className="ecv-ov-bk__tie">
            <thead><tr><th scope="col">All windows, {unit}</th><th scope="col">Stored</th><th scope="col">{partial ? 'Used so far' : 'Used'}</th><th scope="col">{leftWord}</th></tr></thead>
            <tbody>
              {showIex ? <tr><th scope="row"><i className="ecv-ov-bk__dot ecv-ov-sw--iex" />IEX</th><td>{mwh(total.iexKwh)}</td><td>{mwh(total.iexUsedKwh)}</td><td>{mwh(total.iexLeftKwh)}</td></tr> : null}
              {showSolar ? <tr><th scope="row"><i className="ecv-ov-bk__dot ecv-ov-sw--solar" />Solar</th><td>{mwh(total.solarKwh)}</td><td>{mwh(total.solarUsedKwh)}</td><td>{mwh(total.solarLeftKwh)}</td></tr> : null}
            </tbody>
            <tfoot><tr><th scope="row">Total OA</th><td>{mwh(total.deliveredKwh)}</td><td>{mwh(total.usedKwh)}</td><td>{mwh(total.leftKwh)}</td></tr></tfoot>
          </table>
        </div>
        <p>Consumption <b>{withUnit(total.demandKwh)}</b> − OA used <b>{withUnit(total.usedKwh)}</b> = grid <b>{withUnit(total.gridKwh)}</b>
          <br /><b>{pct(total.demandKwh > 0 ? total.usedKwh / total.demandKwh : null)}</b> of consumption from OA</p>
      </div>

      <div className="eg-legend ecv-ov-legend">
        {showIex ? <span><i className="eg-swatch ecv-ov-sw--iex" />IEX</span> : null}
        {showSolar ? <span><i className="eg-swatch ecv-ov-sw--solar" />Solar</span> : null}
        <span><i className="eg-swatch ecv-ov-sw--grid" />Grid</span>
        {showIex ? <span><i className="eg-swatch ecv-ov-bk__l--iex-used" />IEX used from the bucket</span> : null}
        {showSolar && total.solarKwh > EPS ? <span><i className="eg-swatch ecv-ov-bk__l--solar-used" />Solar used from the bucket</span> : null}
        {idle ? <span><i className="eg-swatch ecv-ov-bk__sw--case" />Grey pipe: stored, none used</span> : null}
        <span>Buckets and bars share one scale. Pipe width: energy used in the window.</span>
      </div>

      <details className="ecv-ov-bk__figures">
        <summary>Show figures</summary>
        <div className="ecv-table-wrap">
          <table className="ecv-table">
            <thead>
              <tr><th>Window</th><th>UPSLDC periods</th>
                {showIex ? <th className="num">IEX Purchased ({unit})</th> : null}{showSolar ? <th className="num">Solar Generated ({unit})</th> : null}
                <th className="num">{partial ? 'Consumption (As of Today)' : `Consumption (${unit})`}</th>
                {showIex ? <th className="num">IEX used ({unit})</th> : null}{showSolar ? <th className="num">Solar used ({unit})</th> : null}
                <th className="num">Grid ({unit})</th><th className="num">{leftWord} ({unit})</th><th className="num">From OA</th></tr>
            </thead>
            <tbody>
              {buckets.map((b) => (
                <tr key={b.tod}>
                  <td className="nowrap">{b.label}{b.name ? ` · ${b.name}` : ''}</td>
                  <td>{b.periods.join(', ') || '—'}</td>
                  {showIex ? <td className="num">{mwh(b.iexKwh)}</td> : null}{showSolar ? <td className="num">{mwh(b.solarKwh)}</td> : null}
                  <td className="num">{mwh(b.demandKwh)}</td>
                  {showIex ? <td className="num">{mwh(b.iexUsedKwh)}</td> : null}{showSolar ? <td className="num">{mwh(b.solarUsedKwh)}</td> : null}
                  <td className="num">{mwh(b.gridKwh)}</td><td className="num">{mwh(b.leftKwh)}</td>
                  <td className="num">{pct(b.demandKwh > 0 ? b.usedKwh / b.demandKwh : null)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td>Total</td><td />
                {showIex ? <td className="num">{mwh(total.iexKwh)}</td> : null}{showSolar ? <td className="num">{mwh(total.solarKwh)}</td> : null}
                <td className="num">{mwh(total.demandKwh)}</td>
                {showIex ? <td className="num">{mwh(total.iexUsedKwh)}</td> : null}{showSolar ? <td className="num">{mwh(total.solarUsedKwh)}</td> : null}
                <td className="num">{mwh(total.gridKwh)}</td><td className="num">{mwh(total.leftKwh)}</td>
                <td className="num">{pct(total.demandKwh > 0 ? total.usedKwh / total.demandKwh : null)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
        <p className="eg-muted ecv-ov-bk__note">{source === 'bill'
          ? 'MVAh (thousand kVAh), as the DISCOM bill settles them: UPSLDC’s A (IEX) and B (solar) × (1 − STU loss) × (1 − the bill’s line loss) ÷ its power factor, each period in the bill window it overlaps most, against the bill’s consumption for the window (less any OA carried in). Grid is the bill’s billable units.'
          : 'MWh at the plant: UPSLDC’s A (IEX) and B (solar) after STU and wheeling losses, each period in the DISCOM window it overlaps most. Consumption is the plant meter’s over the window’s hours, so it can differ from the bill’s split.'}</p>
      </details>
    </div>
  );
}
