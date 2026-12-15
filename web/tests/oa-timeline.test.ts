import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dayPoints, daysInMonth, projectedDemand, showDayTick } from '../lib/oa-timeline.ts';

test('projected demand: the metered daily average, per block, for each day ahead', () => {
  const basis = { demandByBlock: [50, 0, 10], withData: 5 };          // 10, 0, 2 a day
  assert.deepEqual(projectedDemand([100, 1, 4], basis, 3), [130, 1, 10]);
  assert.deepEqual(projectedDemand([100, 1, 4], basis, 0), [100, 1, 4]);      // no days ahead: as metered
  assert.deepEqual(projectedDemand([0, 0, 0], null, 31), [0, 0, 0]);         // no meter to average: nothing projected
  assert.deepEqual(projectedDemand([0, 0, 0], { demandByBlock: [1, 1, 1], withData: 0 }, 5), [0, 0, 0]);
});

test('the day slider lists every day of the current month, oldest first', () => {
  assert.equal(dayPoints('2026-12-03').length, 31);
  assert.equal(dayPoints('2026-12-03')[0], '2026-12-01');
  assert.equal(dayPoints('2026-12-03')[30], '2026-12-31');
  assert.equal(dayPoints('2026-02-10').length, 28);
});

test('the month length, leap years included', () => {
  assert.equal(daysInMonth('2026-11'), 30);
  assert.equal(daysInMonth('2028-02'), 29);
});

test('day ticks: every day up to 16, then every fifth day and the last', () => {
  assert.ok(Array.from({ length: 16 }, (_, i) => showDayTick(16, i)).every(Boolean));
  const labelled = Array.from({ length: 31 }, (_, i) => i).filter((i) => showDayTick(31, i));
  assert.deepEqual(labelled, [0, 5, 10, 15, 20, 25, 30]);
});
