import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isYm, monthChoices, monthEnd, monthToDate, shiftMonth } from '../lib/month-period.ts';
import { resolveIexView } from '../lib/iex-period.ts';

test('month arithmetic', () => {
  assert.equal(shiftMonth('2026-01', -1), '2025-12');
  assert.equal(shiftMonth('2026-12', 1), '2027-01');
  assert.equal(monthEnd('2026-02'), '2026-02-28');
  assert.equal(monthEnd('2028-02'), '2028-02-29');
  assert.equal(monthEnd('2026-11'), '2026-11-30');
  assert.ok(isYm('2026-09') && !isYm('2026-13') && !isYm('2026-9') && !isYm(undefined));
});

test('month to date: the current month runs to today, an earlier month is whole', () => {
  assert.deepEqual(monthToDate(undefined, '2026-12-11'), { month: '2026-12', from: '2026-12-01', to: '2026-12-11' });
  assert.deepEqual(monthToDate('2026-12', '2026-12-11'), { month: '2026-12', from: '2026-12-01', to: '2026-12-11' });
  assert.deepEqual(monthToDate('2026-11', '2026-12-11'), { month: '2026-11', from: '2026-11-01', to: '2026-11-30' });
  assert.deepEqual(monthToDate('2025-02', '2026-12-11'), { month: '2025-02', from: '2025-02-01', to: '2025-02-28' });
  // a later month, or junk, falls back to the current one
  assert.equal(monthToDate('2027-01', '2026-12-11').month, '2026-12');
  assert.equal(monthToDate('junk', '2026-12-11').month, '2026-12');
});

test('month choices: newest first, never before the earliest data', () => {
  assert.deepEqual(monthChoices('2026-12-11', 3), ['2026-12', '2026-11', '2026-10']);
  assert.equal(monthChoices('2026-12-11').length, 24);
  assert.deepEqual(monthChoices('2026-12-11', 24, '2026-10-17'), ['2026-12', '2026-11', '2026-10']);
});

test('IEX prices: Month to date takes ?month', () => {
  const v = resolveIexView({ preset: 'mtd', month: '2026-10' }, '2026-12-11', '2026-12-12');
  assert.deepEqual(v, { mode: 'range', from: '2026-10-01', to: '2026-10-31', preset: 'mtd', clamped: false, month: '2026-10' });
  assert.equal(resolveIexView({ preset: 'mtd' }, '2026-12-11', '2026-12-12').to, '2026-12-11');
});
