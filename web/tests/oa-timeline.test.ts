import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dayPoints, showDayTick } from '../lib/oa-timeline.ts';

test('the day slider lists the current month so far, oldest first, and nothing after today', () => {
  assert.deepEqual(dayPoints('2026-12-03'), ['2026-12-01', '2026-12-02', '2026-12-03']);
  assert.equal(dayPoints('2026-12-15').length, 15);
  assert.deepEqual(dayPoints('2026-12-01'), ['2026-12-01']);
});

test('day ticks: every day up to 16, then every fifth day and the last', () => {
  assert.ok(Array.from({ length: 16 }, (_, i) => showDayTick(16, i)).every(Boolean));
  const labelled = Array.from({ length: 31 }, (_, i) => i).filter((i) => showDayTick(31, i));
  assert.deepEqual(labelled, [0, 5, 10, 15, 20, 25, 30]);
});
