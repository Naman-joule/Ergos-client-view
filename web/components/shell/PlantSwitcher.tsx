'use client';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

export interface PlantOption {
  id: number;
  name: string;
  location: string;      // DISCOM or state
  capacity: string;      // "4.5 MW" or "—"
  voltage: string;       // "33 kV" or "—"
  state: string;
  autoTrading: boolean;
  href: string;
  /** a short status shown in the list, e.g. a plan's state on the Planning pages */
  tag?: { text: string; tone?: 'ok' | 'warn' };
}

type Icons = Record<'factory' | 'pin' | 'check' | 'bolt' | 'search' | 'chevron', string>;

/** The client's whole group, offered first in the list (the Overview only): its link, and whether it is shown now. */
export interface GroupOption { href: string; selected: boolean; capacity: string }

/** The client's plants together, offered first on the Savings & bill page: its link, how many plants, and whether it is shown now. */
export interface AllPlants { href: string; count: number; selected: boolean }

/** The id the group takes in the switcher's lists: no plant has it. */
const GROUP_ID = -1;
const Ico = ({ svg }: { svg: string }) => <span className="ecv-ico" aria-hidden="true" dangerouslySetInnerHTML={{ __html: svg }} />;

/**
 * Plant switcher: shows only the selected plant (one row, whatever the plant count). Opening it gives
 * a searchable list grouped by state, with state filters once there are several states; arrow keys and
 * Enter work throughout.
 */
export function PlantSwitcher({ plants, selectedId, icons, group, all }: { plants: PlantOption[]; selectedId: number; icons: Icons; group?: GroupOption | null; all?: AllPlants }) {
  const router = useRouter();
  const collator = useMemo(() => new Intl.Collator('en-IN', { numeric: true, sensitivity: 'base' }), []);
  const sorted = useMemo(() => [...plants].sort((a, b) => collator.compare(a.name, b.name)), [plants, collator]);
  // the one consolidated entry this page offers: the Overview's group, or the Savings & bill page's all plants
  const groupOpt: PlantOption | null = plants.length > 1 && (group || all) ? {
    id: GROUP_ID, name: 'All plants', location: group ? 'Group' : 'Consolidated', capacity: group?.capacity ?? '',
    voltage: `${plants.length} plants`, state: '', autoTrading: false, href: (group ?? all)!.href,
  } : null;
  const onGroup = !!groupOpt && (!!group?.selected || !!all?.selected);
  const selId = onGroup ? GROUP_ID : selectedId;
  const index = Math.max(0, sorted.findIndex((p) => p.id === selectedId));
  const current = onGroup ? groupOpt! : sorted[index]!;

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [state, setState] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const listId = useId();

  const states = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of sorted) m.set(p.state, (m.get(p.state) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [sorted]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sorted.filter((p) => (!state || p.state === state)
      && (!q || [p.name, p.location, p.state].some((v) => v.toLowerCase().includes(q))));
  }, [sorted, query, state]);

  // Group by state (in the order of the filter pills) when there's more than one state in view.
  const groups = useMemo(() => {
    const inView = new Set(filtered.map((p) => p.state));
    if (inView.size < 2) return [{ state: null as string | null, items: filtered }];
    return states.map(([s]) => ({ state: s as string | null, items: filtered.filter((p) => p.state === s) })).filter((g) => g.items.length);
  }, [filtered, states]);
  // the group comes first, while the list isn't narrowed by a search or a state
  const showGroup = !!groupOpt && !query.trim() && !state;
  const flat = useMemo(() => [...(showGroup ? [groupOpt!] : []), ...groups.flatMap((g) => g.items)],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [groups, showGroup, groupOpt?.href]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    setActive(Math.max(0, flat.findIndex((p) => p.id === selId)));
    requestAnimationFrame(() => {
      search.current?.focus();
      list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
    });
    return () => document.removeEventListener('mousedown', close);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => { list.current?.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' }); }, [active]);

  const go = (p: PlantOption | undefined) => { if (p) { setOpen(false); router.push(p.href); } };

  return (
    <div className="ecv-plantsw" ref={root}>
      <div className="ecv-plantsw__row">
        <button type="button" className="eg-account ecv-plantsw__button" aria-haspopup="listbox" aria-expanded={open} aria-controls={listId}
          onClick={() => setOpen((o) => !o)} onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); } }}>
          <span className="eg-plant__icon ecv-plantsw__icon"><Ico svg={icons.factory} /></span>
          <span className="ecv-client-text">
            <span className="eg-overline ecv-client-label">{onGroup ? (group ? `Group · ${sorted.length} plants` : 'Plants · consolidated') : `Plant${sorted.length > 1 ? ` · ${index + 1} of ${sorted.length}` : ''}`}</span>
            <span className="eg-account__name" title={current.name}>{current.name}</span>
            <span className="eg-account__meta ecv-plantsw__meta">
              {onGroup ? (group ? <>{current.capacity} · every plant added together</> : <>{all!.count} plant{all!.count === 1 ? '' : 's'} together</>) : <>{current.capacity} · {current.voltage} · {current.location}</>}{current.autoTrading ? <> · <span title="Auto trading: Joulewise places this plant’s IEX bids every day"><span className="eg-dot eg-dot--live" /> Auto trading</span></> : null}
            </span>
          </span>
          <span className="ecv-chev" aria-hidden="true" dangerouslySetInnerHTML={{ __html: icons.chevron }} />
        </button>
      </div>

      {open ? (
        <div className="ecv-popover ecv-popover--plants" role="dialog" aria-label="Switch plant"
          onKeyDown={(e) => {
            if (e.key === 'Escape') { setOpen(false); return; }
            if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(flat.length - 1, a + 1)); }
            if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
            if (e.key === 'Enter') { e.preventDefault(); go(flat[active]); }
          }}>
          <label className="eg-input ecv-popover__search">
            <Ico svg={icons.search} />
            <input ref={search} value={query} onChange={(e) => { setQuery(e.target.value); setActive(0); }}
              placeholder={`Search ${sorted.length} plants by name or location`} aria-label="Search plants" aria-controls={listId} />
          </label>
          {states.length > 1 ? (
            <div className="eg-pills ecv-pills" role="group" aria-label="Filter by state">
              <button type="button" aria-pressed={!state} onClick={() => { setState(null); setActive(0); }}>All <span className="ecv-pills__n">{sorted.length}</span></button>
              {states.map(([s, n]) => (
                <button key={s} type="button" aria-pressed={state === s} onClick={() => { setState(state === s ? null : s); setActive(0); }}>{s} <span className="ecv-pills__n">{n}</span></button>
              ))}
            </div>
          ) : null}
          <ul className="ecv-options ecv-options--plants" role="listbox" id={listId} aria-label="Plants" ref={list}>
            {showGroup ? (
              <li role="presentation">
                <ul role="presentation" className="ecv-options__items">
                  <li role="option" aria-selected={onGroup}>
                    <Link href={groupOpt!.href} className={'ecv-option ecv-option--plant' + (active === 0 ? ' is-active' : '')}
                      onMouseEnter={() => setActive(0)} onClick={() => setOpen(false)}>
                      <span className="eg-plant__icon ecv-option__icon"><Ico svg={icons.factory} /></span>
                      <span className="ecv-option__text">
                        <b>All plants</b>
                        <small>{group ? `The group · ${sorted.length} plants added together` : `${sorted.length} plants, one consolidated view`}</small>
                      </span>
                      {group ? <span className="ecv-option__cap"><Ico svg={icons.bolt} />{groupOpt!.capacity}<small>{sorted.length} plants</small></span> : null}
                      <span className="ecv-option__check" aria-hidden="true">{onGroup ? <Ico svg={icons.check} /> : null}</span>
                    </Link>
                  </li>
                </ul>
              </li>
            ) : null}
            {groups.map((g) => (
              <li key={g.state ?? 'all'} role="presentation">
                {g.state ? <div className="ecv-options__group"><Ico svg={icons.pin} />{g.state}<span>{g.items.length}</span></div> : null}
                <ul role="presentation" className="ecv-options__items">
                  {g.items.map((p) => {
                    const i = flat.indexOf(p);
                    const on = !onGroup && p.id === selectedId;
                    return (
                      <li key={p.id} role="option" aria-selected={on}>
                        <Link href={p.href} className={'ecv-option ecv-option--plant' + (i === active ? ' is-active' : '')}
                          onMouseEnter={() => setActive(i)} onClick={() => setOpen(false)}>
                          <span className="eg-plant__icon ecv-option__icon"><Ico svg={icons.factory} /></span>
                          <span className="ecv-option__text">
                            <b>{p.name}</b>
                            <small>{p.location}{p.autoTrading ? ' · Auto-trading on' : ''}{p.tag ? <> · <span className={'ecv-tag' + (p.tag.tone ? ` ecv-tag--${p.tag.tone}` : '')}>{p.tag.text}</span></> : null}</small>
                          </span>
                          <span className="ecv-option__cap"><Ico svg={icons.bolt} />{p.capacity}<small>{p.voltage}</small></span>
                          <span className="ecv-option__check" aria-hidden="true">{on ? <Ico svg={icons.check} /> : null}</span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
            {!flat.length ? <li className="ecv-options__empty">No plant matches{query ? ` “${query}”` : ''}{state ? ` in ${state}` : ''}.</li> : null}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
