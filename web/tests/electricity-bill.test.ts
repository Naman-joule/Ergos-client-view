import { test } from 'node:test';
import assert from 'node:assert/strict';
import { billFileName, billMonth, billPath, billRoot, isBillPath, sniffBill } from '../lib/electricity-bill.ts';

const env = (root?: string) => ({ ...(root === undefined ? {} : { ELECTRICITY_BILL_FTP_ROOT: root }) }) as NodeJS.ProcessEnv;

test('bills go in one folder per plant, then year', () => {
  assert.equal(billPath(7, 'Haldiram A65', '2026-11', 'application/pdf', 1, env()), '/7-haldiram-a65/2026/haldiram-a65_2026-11.pdf');
  assert.equal(billPath(7, 'Haldiram A65', '2026-11', 'image/jpeg', 1, env('bills/')), '/bills/7-haldiram-a65/2026/haldiram-a65_2026-11.jpg');
  assert.equal(billPath(7, 'Haldiram A65', '2026-11', 'application/pdf', 2, env()), '/7-haldiram-a65/2026/haldiram-a65_2026-11_2.pdf');
  assert.throws(() => billPath(7, 'x', '2026-11', 'application/pdf', 0, env()));
  assert.throws(() => billPath(0, 'x', '2026-11', 'application/pdf', 1, env()));
  assert.throws(() => billPath(7, 'x', '2026-1', 'application/pdf', 1, env()));
});

test('root: default is the account folder, never climbs out', () => {
  assert.equal(billRoot(env()), '');
  assert.equal(billRoot(env('/a/b/')), '/a/b');
  assert.equal(billRoot(env('../../etc')), '/etc');
});

test('a stored path is served only from its own plant folder', () => {
  const p = billPath(7, 'Haldiram A65', '2026-11', 'application/pdf', 1, env());
  assert.ok(isBillPath(p, 7, env()));
  assert.ok(!isBillPath(p, 70, env()));
  assert.ok(!isBillPath(p, 4, env()));
  assert.ok(!isBillPath('/7-x/../4-y/2026/y_2026-11.pdf', 7, env()));
  assert.ok(!isBillPath('/7-x/2026/x_2026-11.exe', 7, env()));
  assert.ok(!isBillPath('/bills/7-x/2026/x.pdf', 7, env()));
  assert.ok(isBillPath('/bills/7-x/2026/x.pdf', 7, env('/bills')));
});

test('file type comes from the bytes', () => {
  assert.equal(sniffBill(new TextEncoder().encode('%PDF-1.7\n')), 'application/pdf');
  assert.equal(sniffBill(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0])), 'image/jpeg');
  assert.equal(sniffBill(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), 'image/png');
  assert.equal(sniffBill(new TextEncoder().encode('<html>')), null);
  assert.equal(sniffBill(new Uint8Array([])), null);
});

test('bill month: YYYY-MM, from 2015 to next month', () => {
  assert.equal(billMonth('2026-11', '2026-12-14'), '2026-11');
  assert.equal(billMonth('2027-01', '2026-12-14'), '2027-01');
  assert.equal(billMonth('2027-02', '2026-12-14'), null);
  assert.equal(billMonth('2014-12', '2026-12-14'), null);
  assert.equal(billMonth('2026-13', '2026-12-14'), null);
  assert.equal(billMonth(null, '2026-12-14'), null);
});

test('download name', () => {
  assert.equal(billFileName('Haldiram A65', '2026-11', 'application/pdf'), 'Haldiram_A65_electricity_bill_2026-11.pdf');
  assert.equal(billFileName('Haldiram A65', '2026-11', 'image/png', 3), 'Haldiram_A65_electricity_bill_2026-11_3.png');
});
