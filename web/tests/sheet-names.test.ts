import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sheetNames } from '../lib/sheet-names.ts';

test('Excel sheet names: no forbidden characters, 31 at most, unique ignoring case', () => {
  assert.deepEqual(sheetNames(['Haldiram A65', 'HALDIRAM a65', 'A/B: [x]?*', '', 'All plants'], ['All plants']),
    ['Haldiram A65', 'HALDIRAM a65 (2)', 'A B x', 'Plant', 'All plants (2)']);
  const long = sheetNames(['Bharatiyam Beverages Private Limited Unit 1', 'Bharatiyam Beverages Private Limited Unit 2']);
  assert.ok(long.every((x) => x.length <= 31)); assert.notEqual(long[0], long[1]);
  // room left for an ending
  assert.ok(sheetNames(['Bharatiyam Beverages Pvt. Ltd. Unit 1', 'Bharatiyam Beverages Pvt. Ltd. Unit 2'], [], 24).every((x) => x.length <= 24));
});
