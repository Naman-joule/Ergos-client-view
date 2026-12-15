import { test } from 'node:test';
import assert from 'node:assert/strict';
import { meterEnd } from '../lib/oa-buckets.ts';

test('a past month counts its meter to its end', () => {
  assert.equal(meterEnd('2026-11-30', '2026-12-15'), '2026-11-30');
  assert.equal(meterEnd('2026-11-30', '2026-12-15', '2026-11-10'), '2026-11-10');
});

test('the running month counts to today, and an as-of day cuts it earlier', () => {
  assert.equal(meterEnd('2026-12-31', '2026-12-15'), '2026-12-15');
  assert.equal(meterEnd('2026-12-31', '2026-12-15', '2026-12-03'), '2026-12-03');
});

test('as of today is the month as it stands, and no as-of day runs past today', () => {
  assert.equal(meterEnd('2026-12-31', '2026-12-15', '2026-12-15'), meterEnd('2026-12-31', '2026-12-15'));
  assert.equal(meterEnd('2026-12-31', '2026-12-15', '2026-12-20'), '2026-12-15');
});
