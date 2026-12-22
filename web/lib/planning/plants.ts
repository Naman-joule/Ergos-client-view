// The factories that are planned, in the order staff list them. Constants only.

export const PLANNED: readonly { id: number; label: string }[] = [
  { id: 1, label: 'C1' }, { id: 2, label: 'C3' }, { id: 3, label: 'A11' }, { id: 4, label: 'A12A' }, { id: 7, label: 'A65' },
  { id: 10, label: 'B1' }, { id: 11, label: 'B2' }, { id: 12, label: '155' }, { id: 18, label: 'Sandila' },
];
export const labelOf = (id: number): string | null => PLANNED.find((p) => p.id === id)?.label ?? null;

/** The plant whose IEX statements stand in for plants that have too few of their own. */
export const LANDED_FALLBACK_ID = 1;
/** SKU quantities may set this plant's level from the start: its test was reviewed before the tool moved here. */
export const SKU_MODEL_ON: readonly number[] = [2];
/** The first day of meter data the plans use. */
export const DATA_FROM = '2025-11-01';
export const PURCHASES_FROM = '2026-01-01';
export const STATEMENTS_FROM = '2026-06-01';
