'use client';
import { useRouter } from 'next/navigation';
import { Icon } from '../ui/Icon';

export interface MonthOption { month: string; label: string; href: string }

/**
 * Month to date's month: ‹ [December 2026 ▾] ›. Each option is a link target, so the URL stays the single source
 * of truth; picking one navigates there. The arrows are plain links and work without JavaScript.
 * `options` are newest first; `month` is the one shown.
 */
export function MonthPicker({ month, options }: { month: string; options: MonthOption[] }) {
  const router = useRouter();
  const i = options.findIndex((o) => o.month === month);
  const newer = i > 0 ? options[i - 1] : null;
  const older = i >= 0 && i < options.length - 1 ? options[i + 1] : null;
  return (
    <div className="eg-row ecv-monthpick" role="group" aria-label="Month">
      {older
        ? <a className="eg-icon-btn eg-icon-btn--sm" href={older.href} aria-label={`Previous month: ${older.label}`}><Icon name="chevron-left" size={18} /></a>
        : <span className="eg-icon-btn eg-icon-btn--sm ecv-disabled" aria-disabled="true" aria-label="Previous month"><Icon name="chevron-left" size={18} /></span>}
      <label className="eg-input ecv-date ecv-monthpick__select"><Icon name="calendar" size={16} />
        <select aria-label="Month" value={month}
          onChange={(e) => { const o = options.find((x) => x.month === e.target.value); if (o) router.push(o.href); }}>
          {options.map((o) => <option key={o.month} value={o.month}>{o.label}</option>)}
        </select>
        <Icon name="chevron-down" size={14} />
      </label>
      {newer
        ? <a className="eg-icon-btn eg-icon-btn--sm" href={newer.href} aria-label={`Next month: ${newer.label}`}><Icon name="chevron-right" size={18} /></a>
        : <span className="eg-icon-btn eg-icon-btn--sm ecv-disabled" aria-disabled="true" aria-label="Next month"><Icon name="chevron-right" size={18} /></span>}
    </div>
  );
}
