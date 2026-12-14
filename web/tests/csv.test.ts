import { test } from 'node:test';
import assert from 'node:assert/strict';
import { csvCell, toCsv } from '../lib/csv.ts';

test('quotes, escapes and keeps formulas as text', () => {
  assert.equal(csvCell('Haldiram A65'), 'Haldiram A65');
  assert.equal(csvCell('A, B'), '"A, B"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
  assert.equal(csvCell('-5'), "'-5");
  assert.equal(csvCell(-5.25), '-5.25');
  assert.equal(csvCell(null), '');
  assert.equal(csvCell(Number.NaN), '');
});

test('BOM, header and CRLF rows', () => {
  assert.equal(toCsv(['a', 'b'], [[1, 'x'], [null, 2]]), '﻿a,b\r\n1,x\r\n,2\r\n');
});
