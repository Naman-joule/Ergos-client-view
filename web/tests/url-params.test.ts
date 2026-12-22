import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isDbId } from '../lib/db-id.ts';
import { isYmd } from '../lib/time.ts';
import { resolveIexView } from '../lib/iex-period.ts';
import { isReportKind } from '../lib/report-path.ts';

test('ids from a URL must fit the database', () => {
  for (const ok of [1, 2, 900001, 2_147_483_647]) assert.ok(isDbId(ok), String(ok));
  for (const bad of [0, -1, 1.5, 2_147_483_648, 1e99, 9007199254740993, Number.NaN, Infinity, '1', null]) assert.ok(!isDbId(bad), String(bad));
});

test('dates must exist on the calendar', () => {
  for (const ok of ['2026-12-15', '2028-02-29', '2027-01-31']) assert.ok(isYmd(ok), ok);
  for (const bad of ['2026-02-30', '2027-02-29', '2026-13-01', '2026-00-10', '0000-00-00', '2026-12-32', '2026-12', '2026-12-15T00:00', '', null]) assert.ok(!isYmd(bad), String(bad));
});

test('IEX range: impossible dates are ignored, and a future start never carries the range past the last day', () => {
  assert.equal(resolveIexView({ date: '2026-02-30' }, '2026-11-26', '2026-11-27').from, '2026-11-26');
  for (const [from, to] of [['9999-12-31', '9999-12-31'], ['9999-12-31', '2026-11-01'], ['2026-11-01', '9999-12-31']]) {
    const v = resolveIexView({ from, to }, '2026-11-26', '2026-11-27');
    assert.ok(v.from <= v.to && v.to <= '2026-11-27', JSON.stringify(v));
  }
});

test('report kinds: only the four, never built-in names', () => {
  for (const k of ['excel', 'pdf', 'docx', 'zip']) assert.ok(isReportKind(k), k);
  for (const k of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'EXCEL', '']) assert.ok(!isReportKind(k), k);
});
