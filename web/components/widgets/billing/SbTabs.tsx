'use client';

import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react';

export interface SbTab { id: string; label: string; panel: ReactNode }

/**
 * Tabs for the savings and bill page. Each panel mounts the first time it is opened and stays mounted after, so the
 * bill viewer loads the bill while it can be seen; the open tab is in the URL's ?tab= so a link or a reload opens it.
 */
export function SbTabs({ tabs, initial }: { tabs: SbTab[]; initial: string }) {
  const first = tabs.some((t) => t.id === initial) ? initial : tabs[0]?.id ?? '';
  const [open, setOpen] = useState(first);
  // a panel is mounted the first time it's opened and kept after: the bill viewer's PDF frame then loads while visible
  const [seen, setSeen] = useState<string[]>([first]);
  useEffect(() => { setOpen(first); setSeen((s) => (s.includes(first) ? s : [...s, first])); }, [first]);
  const pick = (id: string) => {
    setOpen(id);
    setSeen((s) => (s.includes(id) ? s : [...s, id]));
    const url = new URL(window.location.href);
    if (id === tabs[0]?.id) url.searchParams.delete('tab'); else url.searchParams.set('tab', id);
    window.history.replaceState(window.history.state, '', url);
  };
  const onKey = (e: KeyboardEvent, i: number) => {
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const next = tabs[(i + d + tabs.length) % tabs.length]!;
    pick(next.id);
    document.getElementById(`sb-tab-${next.id}`)?.focus();
  };
  return (
    <div className="ecv-sb-tabs">
      <div className="eg-seg ecv-sb-tabs__list" role="tablist" aria-label="Detail">
        {tabs.map((t, i) => (
          <button key={t.id} id={`sb-tab-${t.id}`} type="button" role="tab" aria-selected={open === t.id} aria-pressed={open === t.id}
            aria-controls={`sb-panel-${t.id}`} tabIndex={open === t.id ? 0 : -1} onClick={() => pick(t.id)} onKeyDown={(e) => onKey(e, i)}>
            {t.label}
          </button>
        ))}
      </div>
      {tabs.map((t) => (
        <div key={t.id} id={`sb-panel-${t.id}`} role="tabpanel" aria-labelledby={`sb-tab-${t.id}`} hidden={open !== t.id} className="ecv-sb-tabs__panel">
          {seen.includes(t.id) ? t.panel : null}
        </div>
      ))}
    </div>
  );
}
