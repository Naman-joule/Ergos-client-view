import { Icon } from '../../ui/Icon';
import { addMonths } from '../../../lib/bill-month';

export interface MonthStep { kicker: string; month: string; note: string }

const SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const short = (ym: string) => `${SHORT[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;

/** The chain for a bill month (YYYY-MM): the OA month before it, the consumption month it bills, and the month it's issued. */
export function billChainSteps(bill: string): MonthStep[] {
  return [
    { kicker: 'OA month', month: short(addMonths(bill, -1)), note: 'IEX and solar drawn from the OA account' },
    { kicker: 'Consumption month', month: short(bill), note: 'The power the bill settles' },
    { kicker: 'Billing month', month: short(addMonths(bill, 1)), note: 'DISCOM bill issued' },
  ];
}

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

/** The same chain as one compact line of chips; `issued` false marks the billing month as not issued yet. */
export function MonthChips({ bill, issued, note }: { bill: string; issued: boolean; note?: string }) {
  const steps = billChainSteps(bill);
  const labels = ['Open access', 'Consumption', 'Bill issued'];
  return (
    <div className="ecv-sb-chain" aria-label="The months this bill covers">
      {steps.map((s, i) => (
        <span key={s.kicker} className="ecv-sb-chain__step">
          {i ? <Icon name="arrow-right" size={14} /> : null}
          <span className={'eg-chip eg-chip--lg ecv-sb-chain__chip' + (i === 2 && !issued ? ' eg-chip--warning' : '')}>
            <span className="ecv-sb-chain__kicker">{labels[i]}</span> <b>{s.month}</b>{i === 2 && !issued ? <span className="ecv-sb-chain__kicker"> · not yet</span> : null}
          </span>
        </span>
      ))}
      {note ? <span className="ecv-sb-chain__note">{note}</span> : null}
    </div>
  );
}
