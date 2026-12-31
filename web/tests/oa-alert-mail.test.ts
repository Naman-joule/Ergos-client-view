import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { OaAlert } from '../lib/oa-alert.ts';
import { renderOaAlertMail } from '../lib/oa-alert-mail.ts';
import { solarSentence } from '../lib/oa-alert-text.ts';

const alert = (over: Partial<OaAlert> = {}): OaAlert => ({
  monthEnd: '2026-12-31', daysLeft: 2,
  windows: [{ label: '11:00–17:00', name: 'Solar hours', iexKwh: 0, bankKwh: 0, solarKwh: 26950, atRiskKwh: 26950, perDayKwh: 13475 }],
  lapseKwh: 0, solarKwh: 26950, bankOutKwh: 26950 * 0.92,
  ...over,
});

test('solar is worded as projected to be banked, not as banked', () => {
  const s = solarSentence(alert(), '2026-12', 'January 2027')!;
  assert.match(s, /is projected to be banked into January 2027 at an 8% loss \(24\.79 MWh\) when December closes/);
  assert.match(s, /It lapses if January 2027 can’t use it\./);
  assert.doesNotMatch(s, /is banked/);
});

test('no solar sentence when no solar is left', () => {
  assert.equal(solarSentence(alert({ solarKwh: 0 }), '2026-12', 'January 2027'), null);
});

test('the group email lists each plant and matches the pop-up wording', () => {
  const mail = renderOaAlertMail({
    groupName: 'Acme', thisMonth: '2026-12', nextMonth: 'January 2027',
    plants: [{ name: 'Plant A', alert: alert() }, { name: 'Plant <B>', alert: null }],
  })!;
  assert.equal(mail.subject, 'OA power may go unused by 31 Dec · Acme');
  assert.match(mail.text, /26\.95 MWh of solar is projected to be banked into January 2027/);
  assert.match(mail.text, /- Plant A: 0\.00 MWh IEX, 0\.00 MWh banked solar, 26\.95 MWh solar left/);
  assert.match(mail.text, /- Plant <B>: nothing at risk/);
  assert.match(mail.html, /Plant &lt;B&gt;/);
  assert.doesNotMatch(mail.html, /Plant <B>/);
});

test('no email when no plant holds anything that would lapse', () => {
  assert.equal(renderOaAlertMail({ groupName: 'Acme', thisMonth: '2026-12', nextMonth: 'January 2027', plants: [{ name: 'A', alert: null }] }), null);
});
