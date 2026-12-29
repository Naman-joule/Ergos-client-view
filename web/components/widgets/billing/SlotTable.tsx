'use client';

// The billing page's By ToD slot table. Every value is a button: clicking it opens the basis under the table, the
// formula and the figures it's worked out from.

import { useState, type ReactNode } from 'react';
import { useBillHighlight } from './BillHighlight';
import { inr, rupees } from '@/lib/format';
import { Chip } from '@/components/ui/Chip';
import type { BillSlot } from '@/lib/bill-savings';

const units = (v: number, dp = 0) => inr(v, dp);
const signed = (v: number, dp = 0) => (v > 0 ? '+' : '') + inr(v, dp);
const diffPct = (ours: number, theirs: number) => (theirs ? (ours - theirs) / theirs : 0);
/** A source's rate, ₹ per kVAh: its cost over its kVAh; '—' when it has none */
const perKvah = (rs: number, kvah: number) => (kvah > 0.5 ? (rs / kvah).toFixed(2) : '—');
const rate2 = (v: number | null) => (v == null ? '—' : v.toFixed(2));

export function Agree({ ok, ours, theirs, unit }: { ok: boolean; ours: number; theirs: number; unit: string }) {
  return ok
    ? <Chip tone="accent" title={`Differs by ${signed(ours - theirs, 1)} ${unit}`}>✓ {signed(diffPct(ours, theirs) * 100, 2)}%</Chip>
    : <Chip tone="warning" title={`Differs by ${signed(ours - theirs, 1)} ${unit}`}>{signed(diffPct(ours, theirs) * 100, 2)}%</Chip>;
}

type Col = 'consumption' | 'periphery' | 'grid_kvah' | 'grid_rate' | 'solar_kvah' | 'solar_rate' | 'iex_kvah' | 'iex_rate' | 'grid_rs' | 'savings';

const colName: Record<Col, string> = {
  consumption: 'Consumption', periphery: 'OA at periphery', grid_kvah: 'Grid kVAh', grid_rate: 'Grid Rate',
  solar_kvah: 'Solar kVAh', solar_rate: 'Solar Rate', iex_kvah: 'IEX kVAh', iex_rate: 'IEX Rate', grid_rs: 'Grid ₹', savings: 'Savings ₹',
};

interface Basis { title: string; formula: string; inputs: [string, string][] }

/** The formula for one figure, and the figures it's worked out from (for a slot, or for the total of all slots). */
function basisOf(x: BillSlot, col: Col, estimated = false): Basis {
  const k = (v: number) => `${units(v)} kVAh`;
  const money = (v: number) => rupees(v);
  const title = `${colName[col]} · ${x.label}`;
  switch (col) {
    case 'consumption':
      return {
        title,
        formula: estimated
          ? 'Estimated slot consumption from metered (or projected) demand ÷ power factor.'
          : 'The consumption metered for this ToD slot, from the bill. Open access beyond the slot’s consumption in the open access month (the bill’s extra purchased) lapses.',
        inputs: estimated
          ? [['Estimated consumption', k(x.consumptionKvah)]]
          : [['Consumption', k(x.consumptionKvah)], ['Lapsed: over the open access month’s use', k(x.overCapKvah)]],
      };
    case 'periphery':
      return {
        title,
        formula: estimated
          ? 'Open access units at the periphery from UPSLDC’s share (A + B) after STU loss.'
          : 'The bill’s open access units at the periphery, checked against UPSLDC’s share (A + B) after the STU loss.',
        inputs: estimated
          ? [['UPSLDC, kWh', units(x.upsldcPeripheryKwh, 1)]]
          : [['Bill, kWh', units(x.billPeripheryKwh, 1)], ['UPSLDC, kWh', units(x.upsldcPeripheryKwh, 1)], ['Agrees', x.peripheryOk ? 'yes' : 'no']],
      };
    case 'grid_kvah':
      return {
        title,
        formula: estimated
          ? 'Estimated grid units: consumption − IEX used − solar used.'
          : 'Billable units from the bill. Ours is what the open access leaves: consumption − IEX used − solar used (each including what other slots credited here at the ToD rate ratio).',
        inputs: estimated
          ? [['Estimated grid', k(x.gridKvah)], ['Consumption', k(x.consumptionKvah)], ['IEX used', k(x.iexUsedKvah)], ['Solar used', k(x.solarUsedKvah)]]
          : [['Billable, bill', k(x.billGridKvah)], ['Ours', k(x.gridKvah)], ['Consumption', k(x.consumptionKvah)],
          ['IEX used', k(x.iexUsedKvah)], ['Solar used', k(x.solarUsedKvah)], ['Of these, credited from other slots', k(x.movedInKvah)]],
      };
    case 'grid_rate':
      return {
        title, formula: 'The DISCOM’s ToD rate for this slot, ₹ per kVAh before FPPA and ED. Landed = rate × (1 + FPPA) × (1 + ED).',
        inputs: [['Rate, ₹/kVAh', rate2(x.rate)], ['ToD %', x.slabPct == null ? '—' : `${signed(x.slabPct)}%`], ['Landed, ₹/kVAh', rate2(x.landedRate)]]
      };
    case 'solar_kvah':
      return {
        title, formula: 'Solar reaching the plant, settled against this slot’s consumption after IEX. What this slot couldn’t use is credited to other slots that drew on the grid, value for value at the ToD rates; the rest is excess.',
        inputs: [['Reaching the plant', k(x.solarKvah)], ['Used', k(x.solarUsedKvah)], ['Credited to other slots', k(x.movedOutKvah)], ['Excess', k(x.excessSolarKvah)]]
      };
    case 'solar_rate':
      return {
        title, formula: 'The solar cost apportioned to this slot, ÷ the solar kVAh reaching the plant in it.',
        inputs: [['Solar cost', money(x.solarRs)], ['Solar reaching the plant', k(x.solarKvah)], ['Rate, ₹/kVAh', perKvah(x.solarRs, x.solarKvah)]]
      };
    case 'iex_kvah':
      return {
        title, formula: 'IEX reaching the plant, settled first against this slot’s consumption. Excess is IEX no slot could use.',
        inputs: [['Reaching the plant', k(x.iexKvah)], ['Used', k(x.iexUsedKvah)], ['Excess', k(x.excessIexKvah)]]
      };
    case 'iex_rate':
      return {
        title, formula: 'The IEX cost apportioned to this slot (with CSS), ÷ the IEX kVAh reaching the plant in it.',
        inputs: [['IEX cost', money(x.iexRs)], ['IEX reaching the plant', k(x.iexKvah)], ['Rate, ₹/kVAh', perKvah(x.iexRs, x.iexKvah)]]
      };
    case 'grid_rs':
      return {
        title, formula: 'Billable kVAh × the ToD rate, before FPPA and ED.',
        inputs: [['Billable', k(x.billGridKvah)], ['Rate, ₹/kVAh', rate2(x.rate)], ['Grid ₹', money(x.gridRs)]]
      };
    case 'savings': {
      const avoided = x.consumptionKvah - x.billGridKvah;
      return {
        title, formula: 'Grid units avoided × the landed rate, less this slot’s IEX and solar cost.',
        inputs: [['Consumption', k(x.consumptionKvah)], ['Billable', k(x.billGridKvah)], ['Avoided', k(avoided)],
        ['Landed, ₹/kVAh', rate2(x.landedRate)], ['Avoided value', x.landedRate == null ? '—' : money(avoided * x.landedRate)],
        ['IEX cost', money(x.iexRs)], ['Solar cost', money(x.solarRs)], ['Savings', money(x.savingsRs)]]
      };
    }
  }
}

/** All the slots added up, as the total row shows them (the total's rates come from its own sums). */
function totalOf(slots: BillSlot[]): BillSlot {
  const t: Record<string, unknown> = { ...slots[0] };
  for (const key of Object.keys(slots[0] ?? {})) {
    if (typeof (slots[0] as unknown as Record<string, unknown>)[key] === 'number') {
      t[key] = slots.reduce((a, x) => a + ((x as unknown as Record<string, number>)[key] ?? 0), 0);
    }
  }
  return { ...(t as unknown as BillSlot), tod: 0, label: 'Total', periods: [], hours: null, rate: null, slabPct: null, landedRate: null };
}

/** The bill's printed figure behind a slot value, if the bill prints it: billable kVAh, rate and amount per slot. */
function figureFor(x: BillSlot, col: Col): { key: string; text: string } | null {
  if (x.tod <= 0) return null;
  if (col === 'consumption') return { key: `tod.${x.tod}.consumption_kvah`, text: `${units(x.consumptionKvah)} kVAh` };
  if (col === 'grid_kvah') return { key: `tod.${x.tod}.billable_kvah`, text: `${units(x.billGridKvah)} kVAh` };
  if (col === 'grid_rate') return x.rate == null ? null : { key: `tod.${x.tod}.rate`, text: `₹${rate2(x.rate)} per kVAh` };
  if (col === 'grid_rs') return { key: `tod.${x.tod}.amount`, text: rupees(x.gridRs, 2) };
  return null;
}

export function SlotTable({ slots, estimated = false }: { slots: BillSlot[]; estimated?: boolean }) {
  const [open, setOpen] = useState<{ id: string; x: BillSlot; col: Col } | null>(null);
  const bill = useBillHighlight();
  const total = totalOf(slots);
  // a value's button: pressed while its basis is open; a second click closes it
  const val = (x: BillSlot, col: Col, children: ReactNode) => {
    const id = `${x.tod}:${col}`;
    return (
      <button type="button" className="ecv-basis-btn" aria-pressed={open?.id === id}
        aria-label={`${colName[col]}, ${x.label}: show how it's worked out`}
        onClick={() => {
          setOpen(open?.id === id ? null : { id, x, col });
          const f = estimated ? null : figureFor(x, col);
          if (f && bill.has(f.key)) bill.toggle(f.key, f.text);
        }}>{children}</button>
    );
  };
  const tot = (k: keyof BillSlot) => total[k] as number;
  const basis = open ? basisOf(open.x, open.col, estimated) : null;

  return (
    <>
      <div className="ecv-table-wrap">
        <table className="ecv-table">
          <thead>
            <tr>
              <th>ToD slot</th><th className="num">Consumption kVAh</th><th className="num">OA at periphery kWh</th>
              <th className="num">Grid kVAh</th><th className="num">Grid Rate</th>
              <th className="num">Solar kVAh</th><th className="num">Solar Rate</th>
              <th className="num">IEX kVAh</th><th className="num">IEX Rate</th>
              <th className="num">Amount ₹</th><th className="num ecv-sticky-end">Savings ₹</th>
            </tr>
          </thead>
          <tbody>
            {slots.map((x) => (
              <tr key={x.tod}>
                <td className="nowrap">{x.label}<small className="ecv-sub">UPSLDC {x.periods.join(', ') || '—'}</small></td>
                <td className="num">{val(x, 'consumption', units(x.consumptionKvah))}{x.overCapKvah > 0.5 ? <small className="ecv-sub">{units(x.overCapKvah)} over the OA month’s use, lapsed</small> : null}</td>
                <td className="num">{val(x, 'periphery', units(x.billPeripheryKwh, 1))}{!estimated ? <small className="ecv-sub">UPSLDC {units(x.upsldcPeripheryKwh, 1)} <Agree ok={x.peripheryOk} ours={x.upsldcPeripheryKwh} theirs={x.billPeripheryKwh} unit="kWh" /></small> : null}</td>
                <td className="num">{val(x, 'grid_kvah', units(x.billGridKvah))}{!estimated ? <small className="ecv-sub">ours {units(x.gridKvah)} <Agree ok={x.gridOk} ours={x.gridKvah} theirs={x.billGridKvah} unit="kVAh" /></small> : null}</td>
                <td className="num">{val(x, 'grid_rate', rate2(x.rate))}{x.slabPct ? <small className="ecv-sub">{signed(x.slabPct)}% ToD</small> : null}</td>
                <td className="num">{val(x, 'solar_kvah', units(x.solarUsedKvah))}{x.movedOutKvah > 0.5 ? <small className="ecv-sub">{units(x.movedOutKvah)} to other slots</small> : null}{x.excessSolarKvah > 0.5 ? <small className="ecv-sub"><Chip tone="warning">{units(x.excessSolarKvah)} excess</Chip></small> : null}</td>
                <td className="num">{val(x, 'solar_rate', perKvah(x.solarRs, x.solarKvah))}</td>
                <td className="num">{val(x, 'iex_kvah', units(x.iexUsedKvah))}{x.excessIexKvah > 0.5 ? <small className="ecv-sub"><Chip tone="warning">{units(x.excessIexKvah)} excess</Chip></small> : null}</td>
                <td className="num">{val(x, 'iex_rate', perKvah(x.iexRs, x.iexKvah))}</td>
                <td className="num">{val(x, 'grid_rs', rupees(x.gridRs))}</td>
                <td className="num ecv-sticky-end">{val(x, 'savings', <b>{rupees(x.savingsRs)}</b>)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td>Total</td>
              <td className="num">{val(total, 'consumption', units(tot('consumptionKvah')))}</td>
              <td className="num">{val(total, 'periphery', units(tot('billPeripheryKwh'), 1))}</td>
              <td className="num">{val(total, 'grid_kvah', units(tot('billGridKvah')))}</td>
              <td />
              <td className="num">{val(total, 'solar_kvah', units(tot('solarUsedKvah')))}</td>
              <td className="num">{val(total, 'solar_rate', perKvah(tot('solarRs'), tot('solarKvah')))}</td>
              <td className="num">{val(total, 'iex_kvah', units(tot('iexUsedKvah')))}</td>
              <td className="num">{val(total, 'iex_rate', perKvah(tot('iexRs'), tot('iexKvah')))}</td>
              <td className="num">{val(total, 'grid_rs', rupees(tot('gridRs')))}</td>
              <td className="num ecv-sticky-end">{val(total, 'savings', rupees(tot('savingsRs')))}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      {basis ? (
        <div className="ecv-basis" role="region" aria-label="How this figure is worked out">
          <div className="ecv-basis__head">
            <b>{basis.title}</b>
            <button type="button" className="eg-btn eg-btn--sm" onClick={() => setOpen(null)} aria-label="Close">×</button>
          </div>
          <p>{basis.formula}</p>
          <dl>
            {basis.inputs.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
          </dl>
        </div>
      ) : null}
    </>
  );
}
