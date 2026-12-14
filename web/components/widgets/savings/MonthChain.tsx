import { Icon } from '../../ui/Icon';

export interface MonthStep { kicker: string; month: string; note: string }

/** OA month → consumption month → bill issued, as three cards with arrows. `plain` for a page background
 *  (the default is drawn on Realised savings' folder). */
export function MonthChain({ steps, plain }: { steps: MonthStep[]; plain?: boolean }) {
  return (
    <div className={'ecv-months' + (plain ? ' ecv-months--plain' : '')}>
      {steps.map((s, i) => (
        <div key={s.kicker} style={{ display: 'contents' }}>
          {i ? <span className="ecv-months__arrow" aria-hidden="true"><Icon name="arrow-right" size={22} /></span> : null}
          <div className="ecv-month">
            <span className="ecv-month__kicker">{s.kicker}</span>
            <b>{s.month}</b>
            <span>{s.note}</span>
          </div>
        </div>
      ))}
    </div>
  );
}
