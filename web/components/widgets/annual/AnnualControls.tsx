'use client';
import { useRouter } from 'next/navigation';
import { Icon } from '@/components/ui/Icon';

export interface YearOption { fy: string; label: string; href: string }

/** The financial year: a select whose options are links, so the URL stays the single source of truth. */
export function YearPicker({ fy, options }: { fy: string; options: YearOption[] }) {
  const router = useRouter();
  return (
    <label className="eg-input ecv-date ecv-monthpick__select"><Icon name="calendar" size={16} />
      <select aria-label="Financial year" value={fy}
        onChange={(e) => { const o = options.find((x) => x.fy === e.target.value); if (o) router.push(o.href); }}>
        {options.map((o) => <option key={o.fy} value={o.fy}>{o.label}</option>)}
      </select>
      <Icon name="chevron-down" size={14} />
    </label>
  );
}

export function PrintButton() {
  return (
    <button type="button" className="ecv-sheet ecv-export" onClick={() => window.print()} title="Print, or save as PDF: A4 landscape">
      <Icon name="file" size={14} />Print
    </button>
  );
}
