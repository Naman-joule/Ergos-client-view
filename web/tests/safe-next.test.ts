import { test } from 'node:test';
import assert from 'node:assert/strict';
import { safeNext } from '../lib/safe-next.ts';

const site = (path: string) => new URL(path, 'https://app.example').origin === 'https://app.example';

test('after sign-in, only pages of this site', () => {
  const hostile = [
    '//evil.example', 'https://evil.example', 'http:/evil.example', '/\\evil.example', '\\\\evil.example', '//\\evil',
    'javascript:alert(1)', 'data:text/html,x', ' /x', '/\t/evil.example', '/\n/evil.example',
    '/.//evil.example', '/./\\evil.example', '/x/..//evil.example', '/%2e//evil.example', '//evil.example/%2e%2e',
  ];
  for (const h of hostile) {
    const out = safeNext(h);
    assert.ok(site(out), `${JSON.stringify(h)} -> ${out}`);
    assert.ok(!out.startsWith('//') && !out.startsWith('/\\'), `${JSON.stringify(h)} -> ${out}`);
  }
});

test('never back to sign-in or sign-out, and nothing that is not a path', () => {
  for (const x of ['/login', '/login/', '/login?next=//evil', '/logout', null, undefined, 42, ['/x'], '']) assert.equal(safeNext(x), '/');
});

test('ordinary pages are kept', () => {
  assert.equal(safeNext('/billing?plant=2'), '/billing?plant=2');
  assert.equal(safeNext('/planning?factory=2&month=2027-01'), '/planning?factory=2&month=2027-01');
  assert.equal(safeNext('/./billing'), '/billing');
});
