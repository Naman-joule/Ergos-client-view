'use client';
import type { ReactNode } from 'react';
import { useRouter } from 'next/navigation';

/**
 * Clickable date chip in DayPager: displays the formatted day (and TODAY/TOMORROW badge) and opens the
 * browser's native calendar picker on click so the user can jump directly to any day up to `max`.
 */
export function DayDatePicker({ date, today, max, label, badge, dateHrefPattern, todayHref, iconHtml }: {
  date: string;
  today: string;
  max: string;
  label: string;
  badge: string | null;
  dateHrefPattern: string;
  todayHref: string;
  iconHtml: ReactNode;
}) {
  const router = useRouter();
  return (
    <label className="eg-chip eg-chip--lg ecv-daypick" title="Pick a date">
      {iconHtml}
      <span>{label}</span>
      {badge ? <span className="eg-chip eg-chip--accent ecv-today-badge">{badge}</span> : null}
      <input
        type="date"
        className="ecv-daypick__input"
        value={date}
        max={max}
        aria-label={`Selected date: ${label}. Pick a date`}
        onClick={(e) => {
          try {
            (e.currentTarget as HTMLInputElement & { showPicker?: () => void }).showPicker?.();
          } catch {}
        }}
        onChange={(e) => {
          const v = e.target.value;
          if (!v || v > max) return;
          router.push(v === today ? todayHref : dateHrefPattern.replace('__DATE__', v));
        }}
      />
    </label>
  );
}

