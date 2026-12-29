import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shortNames } from '../lib/plant-names.ts';

test('a first word every plant shares is dropped', () => {
  assert.deepEqual(shortNames(['HALDIRAM A11', 'Haldiram 155', 'HALDIRAM C1']), ['A11', '155', 'C1']);
});

test('names that do not all share it are kept whole', () => {
  assert.deepEqual(shortNames(['HALDIRAM A11', 'Sandila']), ['HALDIRAM A11', 'Sandila']);
  assert.deepEqual(shortNames(['HALDIRAM A11', 'Other C3']), ['HALDIRAM A11', 'Other C3']);
});
