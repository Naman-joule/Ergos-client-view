'use client';
// The All plants "Savings by plant" rows, each opening like an accordion onto that plant's own open access table by
// ToD slot. The cells and the table are rendered on the server and passed in; only which rows are open lives here.
// Several can be open at once, to compare plants.

import { Fragment, useState, type ReactNode } from 'react';
import { Icon } from '@/components/ui/Icon';

export interface AccordionRow {
  key: number;
  /** the plant's short name, shown in the first column, and its full name for the hover */
  label: string; title: string;
  /** the row's other cells (<td>s) */
  cells: ReactNode;
  /** what opens under the row */
  detail: ReactNode;
}

export function PlantAccordionRows({ rows, cols }: { rows: AccordionRow[]; cols: number }) {
  const [open, setOpen] = useState<ReadonlySet<number>>(() => new Set());
  const toggle = (k: number) => setOpen((o) => {
    const n = new Set(o);
    if (n.has(k)) n.delete(k); else n.add(k);
    return n;
  });
  return (
    <tbody>
      {rows.map((r) => {
        const isOpen = open.has(r.key);
        const id = `ecv-all-detail-${r.key}`;
        return (
          <Fragment key={r.key}>
            <tr className={isOpen ? 'ecv-all-row is-open' : 'ecv-all-row'}
              onClick={(e) => { if (!(e.target as HTMLElement).closest('button, a')) toggle(r.key); }}>
              <th scope="row" title={r.title}>
                <button type="button" className="ecv-all-row__toggle" aria-expanded={isOpen} aria-controls={id} onClick={() => toggle(r.key)}>
                  <span className="ecv-all-row__chev"><Icon name="chevron-right" size={14} /></span>{r.label}
                </button>
              </th>
              {r.cells}
            </tr>
            {isOpen ? (
              <tr className="ecv-all-detail" id={id}>
                <td colSpan={cols}><div className="ecv-all-detail__panel">{r.detail}</div></td>
              </tr>
            ) : null}
          </Fragment>
        );
      })}
    </tbody>
  );
}
