'use client';

import { useEffect, useRef, useState } from 'react';

export interface PickerPlant { id: number; name: string; clientId: number; client: string }

/**
 * Several plants at once, for a GET form: checkboxes named `name`, grouped by client, with All / None and a
 * per-client toggle. Closes on Escape or a click outside.
 */
export function PlantPicker({ plants, selected, name = 'dp' }: { plants: PickerPlant[]; selected: number[]; name?: string }) {
  const [on, setOn] = useState(() => new Set(selected));
  const box = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent | KeyboardEvent) => {
      const d = box.current;
      if (!d?.open) return;
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !d.contains(e.target as Node)) d.open = false;
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', close); };
  }, []);

  const clients = [...new Map(plants.map((p) => [p.clientId, p.client])).entries()];
  const toggle = (ids: number[], value: boolean) => setOn((cur) => {
    const next = new Set(cur);
    for (const id of ids) if (value) next.add(id); else next.delete(id);
    return next;
  });
  const picked = plants.filter((p) => on.has(p.id));
  const summary = !picked.length ? 'Pick plants' : picked.length === 1 ? picked[0]!.name
    : picked.length === plants.length ? `All ${plants.length} plants` : `${picked.length} plants`;

  return (
    <details className="ecv-pp" ref={box}>
      <summary className="eg-input ecv-pp__summary" aria-label={`Plants: ${summary}`}>{summary}</summary>
      <div className="ecv-pp__menu" role="group" aria-label="Plants">
        <div className="ecv-pp__all">
          <button type="button" className="eg-btn eg-btn--sm eg-btn--ghost" onClick={() => toggle(plants.map((p) => p.id), true)}>All</button>
          <button type="button" className="eg-btn eg-btn--sm eg-btn--ghost" onClick={() => setOn(new Set())}>None</button>
        </div>
        {clients.map(([cid, cname]) => {
          const mine = plants.filter((p) => p.clientId === cid);
          const all = mine.every((p) => on.has(p.id));
          return (
            <fieldset key={cid} className="ecv-pp__client">
              {clients.length > 1 ? (
                <legend><label><input type="checkbox" checked={all} onChange={(e) => toggle(mine.map((p) => p.id), e.target.checked)} /> {cname}</label></legend>
              ) : null}
              {mine.map((p) => (
                <label key={p.id} className="ecv-pp__plant">
                  <input type="checkbox" name={name} value={p.id} checked={on.has(p.id)} onChange={(e) => toggle([p.id], e.target.checked)} /> {p.name}
                </label>
              ))}
            </fieldset>
          );
        })}
      </div>
    </details>
  );
}
