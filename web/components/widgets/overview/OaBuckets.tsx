import type { CSSProperties } from 'react';
import { inr } from '@/lib/format';
import type { OaBucket, OaBucketTotal } from '@/lib/oa-buckets';

const mwh = (kwh: number) => inr(kwh / 1000, 2);
const pct = (share: number | null) => (share == null ? '—' : `${Math.round(share * 100)}%`);
const EPS = 0.5;

// Geometry, px. Buckets and bars share one scale (px per kWh), so a height means the same energy in both; the two
// panels split PLOT_H by what they have to show, and neither gets shorter than MIN_H.
const PLOT_H = 330, MIN_H = 84, GAP = 44, HEAD = 10;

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
 */
export function OaBuckets({ buckets, total, partial, source, oaLabel, monthText }: {
  buckets: OaBucket[]; total: OaBucketTotal; partial: boolean; source: 'bill' | 'meter'; oaLabel: string; monthText: string;
}) {
  const unit = source === 'bill' ? 'MVAh' : 'MWh';
  const leftWord = partial ? 'Not used yet' : 'Left unused';
  const maxStored = Math.max(1, ...buckets.map((b) => b.deliveredKwh));
  const maxDemand = Math.max(1, ...buckets.map((b) => b.demandKwh));
  const maxUsed = Math.max(1, ...buckets.map((b) => Math.max(b.iexUsedKwh, b.solarUsedKwh)));
  const k = PLOT_H / (maxStored + maxDemand);
  const px = (kwh: number) => Math.round(kwh * k * 10) / 10;
  const bucketH = Math.max(MIN_H, Math.round(px(maxStored)) + HEAD);
  const graphH = Math.max(MIN_H, Math.round(px(maxDemand)) + HEAD);
  // the amount left, written on its own part of the bucket when the part is tall enough (it's above the bucket too)
  const chip = (name: string, kwh: number) => (px(kwh) >= 18
    ? <span className="ecv-ov-bk__chip"><span>{name} </span>{mwh(kwh)}</span> : null);
  const lane = (v: number) => (v > EPS ? 3 + 7 * (v / maxUsed) : 0);
  const idle = buckets.some((b) => (b.iexKwh > EPS && b.iexUsedKwh <= EPS) || (b.solarKwh > EPS && b.solarUsedKwh <= EPS));
  const ticks = ticksTo(maxDemand / 1000, px(maxDemand));
  const tickText = (t: number) => inr(t, ticks.length > 1 && ticks[1]! < 1 ? 2 : 0);

  return (
    <div className="ecv-ov-bk" style={{ '--n': buckets.length, '--bucket': `${bucketH}px`, '--gap': `${GAP}px`, '--graph': `${graphH}px` } as CSSProperties}>
      <div className="ecv-ov-bk__row">
        {buckets.map((b) => (
          <div key={b.tod} className="ecv-ov-bk__head">
            <b>{b.label}</b>
            <span>{b.name ?? (b.tod === 0 ? 'Periods in no window' : `TOD-${b.tod}`)}</span>
            <span><b>{mwh(b.deliveredKwh)}</b> stored</span>
            <dl className="ecv-ov-bk__remain">
              {b.iexKwh > EPS ? <div><dt><i className="ecv-ov-bk__dot ecv-ov-sw--iex" />IEX left</dt><dd>{mwh(b.iexLeftKwh)}</dd></div> : null}
              {b.solarKwh > EPS ? <div><dt><i className="ecv-ov-bk__dot ecv-ov-sw--solar" />Solar left</dt><dd>{mwh(b.solarLeftKwh)}</dd></div> : null}
            </dl>
          </div>
        ))}
      </div>

      <div className="ecv-ov-bk__plot">
        <span className="ecv-ov-bk__axis ecv-ov-bk__axis--bucket"><b>OA stored</b>{oaLabel}</span>
        <span className="ecv-ov-bk__axis ecv-ov-bk__axis--graph"><b>Consumption</b>{unit}</span>
        {ticks.map((t) => (
          <i key={t} className={`ecv-ov-bk__tick${t === 0 ? ' ecv-ov-bk__tick--base' : ''}`} style={{ bottom: px(t * 1000) }}><span>{tickText(t)}</span></i>
        ))}
        <div className="ecv-ov-bk__row ecv-ov-bk__cols">
          {buckets.map((b) => {
            const pipes = ([
              { key: 'iex', stored: b.iexKwh, used: b.iexUsedKwh, to: b.iexUsedKwh },
              { key: 'solar', stored: b.solarKwh, used: b.solarUsedKwh, to: b.usedKwh },
            ] as const).filter((p) => p.stored > EPS);
            return (
              <div key={b.tod} className="ecv-ov-bk__col">
                <div className="ecv-ov-bk__bucket" role="img"
                  aria-label={`${b.label} bucket: ${mwh(b.iexKwh)} ${unit} IEX and ${mwh(b.solarKwh)} ${unit} solar stored from ${oaLabel}; ${mwh(b.usedKwh)} used; left: IEX ${mwh(b.iexLeftKwh)}, solar ${mwh(b.solarLeftKwh)}`}>
                  <span className="ecv-ov-bk__l ecv-ov-bk__l--iex" style={{ height: px(b.iexLeftKwh) }}>{chip('IEX', b.iexLeftKwh)}</span>
                  <span className="ecv-ov-bk__l ecv-ov-bk__l--solar" style={{ height: px(b.solarLeftKwh) }}>{chip('Solar', b.solarLeftKwh)}</span>
                  <span className="ecv-ov-bk__l ecv-ov-bk__l--iex-used" style={{ height: px(b.iexUsedKwh) }} />
                  <span className="ecv-ov-bk__l ecv-ov-bk__l--solar-used" style={{ height: px(b.solarUsedKwh) }} />
                  {b.deliveredKwh > EPS && b.leftKwh <= EPS ? <span className="ecv-ov-bk__chip ecv-ov-bk__chip--empty">All used</span> : null}
                </div>
                <div className="ecv-ov-bk__bar" role="img"
                  aria-label={`${b.label} consumption in ${monthText}: ${mwh(b.demandKwh)} ${unit}, from IEX ${mwh(b.iexUsedKwh)}, solar ${mwh(b.solarUsedKwh)} and grid ${mwh(b.gridKwh)}`}>
                  <span className="ecv-ov-bk__l ecv-ov-bk__l--iex" style={{ height: px(b.iexUsedKwh) }} />
                  <span className="ecv-ov-bk__l ecv-ov-bk__l--solar" style={{ height: px(b.solarUsedKwh) }} />
                  <span className="ecv-ov-bk__l ecv-ov-bk__l--grid" style={{ height: px(b.gridKwh) }}>{px(b.gridKwh) >= 18 ? <em>Grid</em> : null}</span>
                </div>
                {pipes.map((p, i) => (
                  <span key={p.key} aria-hidden="true" className={`ecv-ov-bk__pipe ecv-ov-bk__pipe--${p.key}`}
                    style={{ '--x': `${pipes.length === 1 ? 0 : i === 0 ? -11 : 11}px`, '--w': `${lane(p.used)}px`,
                      bottom: p.used > EPS ? px(p.to) : px(b.demandKwh) } as CSSProperties}><i /></span>
                ))}
              </div>
            );
          })}
        </div>
      </div>

      <div className="ecv-ov-bk__row">
        {buckets.map((b) => (
          <div key={b.tod} className="ecv-ov-bk__cap">
            <b>{b.label}</b>
            <span className="ecv-ov-bk__cover"><b>{pct(b.demandKwh > 0 ? b.usedKwh / b.demandKwh : null)}</b> from OA</span>
            <dl>
              <div><dt>Consumption</dt><dd>{mwh(b.demandKwh)}</dd></div>
              <div><dt><i className="ecv-ov-bk__dot ecv-ov-sw--iex" />IEX</dt><dd>{mwh(b.iexUsedKwh)}</dd></div>
              <div><dt><i className="ecv-ov-bk__dot ecv-ov-sw--solar" />Solar</dt><dd>{mwh(b.solarUsedKwh)}</dd></div>
              <div><dt><i className="ecv-ov-bk__dot ecv-ov-sw--grid" />Grid</dt><dd>{mwh(b.gridKwh)}</dd></div>
              {b.carriedKwh > EPS ? <div><dt>Carried in</dt><dd>{mwh(b.carriedKwh)}</dd></div> : null}
            </dl>
          </div>
        ))}
      </div>

      <div className="ecv-ov-bk__sum">
        <table className="ecv-ov-bk__tie">
          <thead><tr><th scope="col">All windows, {unit}</th><th scope="col">Stored</th><th scope="col">{partial ? 'Used so far' : 'Used'}</th><th scope="col">{leftWord}</th></tr></thead>
          <tbody>
            <tr><th scope="row"><i className="ecv-ov-bk__dot ecv-ov-sw--iex" />IEX</th><td>{mwh(total.iexKwh)}</td><td>{mwh(total.iexUsedKwh)}</td><td>{mwh(total.iexLeftKwh)}</td></tr>
            <tr><th scope="row"><i className="ecv-ov-bk__dot ecv-ov-sw--solar" />Solar</th><td>{mwh(total.solarKwh)}</td><td>{mwh(total.solarUsedKwh)}</td><td>{mwh(total.solarLeftKwh)}</td></tr>
          </tbody>
          <tfoot><tr><th scope="row">Total OA</th><td>{mwh(total.deliveredKwh)}</td><td>{mwh(total.usedKwh)}</td><td>{mwh(total.leftKwh)}</td></tr></tfoot>
        </table>
        <p>Consumption <b>{mwh(total.demandKwh)}</b> − OA used <b>{mwh(total.usedKwh)}</b> = grid <b>{mwh(total.gridKwh)}</b> {unit}
          <br /><b>{pct(total.demandKwh > 0 ? total.usedKwh / total.demandKwh : null)}</b> of consumption from OA</p>
      </div>

      <div className="eg-legend ecv-ov-legend">
        <span><i className="eg-swatch ecv-ov-sw--iex" />IEX</span>
        <span><i className="eg-swatch ecv-ov-sw--solar" />Solar</span>
        <span><i className="eg-swatch ecv-ov-sw--grid" />Grid</span>
        <span><i className="eg-swatch ecv-ov-bk__l--iex-used" />IEX used from the bucket</span>
        {total.solarKwh > EPS ? <span><i className="eg-swatch ecv-ov-bk__l--solar-used" />Solar used from the bucket</span> : null}
        {idle ? <span><i className="eg-swatch ecv-ov-bk__sw--case" />Grey pipe: stored, none used</span> : null}
        <span>Buckets and bars share one scale. Pipe width: energy used in the window.</span>
      </div>

      <details className="ecv-ov-bk__figures">
        <summary>Show figures</summary>
        <div className="ecv-table-wrap">
          <table className="ecv-table">
            <thead>
              <tr><th>Window</th><th>UPSLDC periods</th><th className="num">IEX stored</th><th className="num">Solar stored</th><th className="num">Consumption</th>
                <th className="num">IEX used</th><th className="num">Solar used</th><th className="num">Grid</th><th className="num">{leftWord}</th><th className="num">From OA</th></tr>
            </thead>
            <tbody>
              {buckets.map((b) => (
                <tr key={b.tod}>
                  <td className="nowrap">{b.label}{b.name ? ` · ${b.name}` : ''}</td>
                  <td>{b.periods.join(', ') || '—'}</td>
                  <td className="num">{mwh(b.iexKwh)}</td><td className="num">{mwh(b.solarKwh)}</td><td className="num">{mwh(b.demandKwh)}</td>
                  <td className="num">{mwh(b.iexUsedKwh)}</td><td className="num">{mwh(b.solarUsedKwh)}</td>
                  <td className="num">{mwh(b.gridKwh)}</td><td className="num">{mwh(b.leftKwh)}</td>
                  <td className="num">{pct(b.demandKwh > 0 ? b.usedKwh / b.demandKwh : null)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td>Total</td><td />
                <td className="num">{mwh(total.iexKwh)}</td><td className="num">{mwh(total.solarKwh)}</td><td className="num">{mwh(total.demandKwh)}</td>
                <td className="num">{mwh(total.iexUsedKwh)}</td><td className="num">{mwh(total.solarUsedKwh)}</td>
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
