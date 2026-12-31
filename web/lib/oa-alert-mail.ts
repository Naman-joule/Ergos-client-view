// The month-end OA warning as one group email: the same wording as the Overview pop-up, a line per window, and a table
// with a line for each plant. Pure (no database), so the node:test suite can load it. Sent by sync/oa_alert_mail.py.

import { groupOaAlert, type OaAlert } from './oa-alert.ts';
import { and, dayMon, estimateSentence, headline, lapseSentence, mwh, solarSentence, windowLine } from './oa-alert-text.ts';

export interface OaAlertMailInput {
  /** the group's name, for the subject and the heading */
  groupName: string;
  /** the running month, 'YYYY-MM', and the month after it, as a label ('January 2027') */
  thisMonth: string;
  nextMonth: string;
  /** each plant's own warning (null: none for it this month), in the order to list them */
  plants: { name: string; alert: OaAlert | null }[];
}

export interface OaAlertMail { subject: string; text: string; html: string }

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** The email for the group's warning, or null when no plant has one. */
export function renderOaAlertMail(input: OaAlertMailInput): OaAlertMail | null {
  const group = groupOaAlert(input.plants);
  if (!group) return null;
  const { thisMonth, nextMonth } = input;
  const subject = `${headline(group).replace(/\.$/, '')} · ${input.groupName}`;

  const lapse = lapseSentence(group);
  const solar = solarSentence(group, thisMonth, nextMonth);
  const windowsLabel = and(group.windows.map((w) => w.label));

  // one row per plant: what it still holds at the month's end, and what it would take a day to use it
  const rows = input.plants.map((p) => {
    const a = p.alert;
    return {
      name: p.name,
      iex: a ? a.windows.reduce((s, w) => s + w.iexKwh, 0) : 0,
      bank: a ? a.windows.reduce((s, w) => s + w.bankKwh, 0) : 0,
      solar: a ? a.solarKwh : 0,
      perDay: a ? a.windows.reduce((s, w) => s + w.perDayKwh, 0) : 0,
    };
  });

  const textLines = [
    headline(group),
    estimateSentence(),
    ...(lapse ? [lapse] : []),
    ...(solar ? [solar] : []),
    '',
    `Please increase production in ${windowsLabel}:`,
    ...group.windows.map((w) => `- ${w.label}${w.name ? ` (${w.name})` : ''}: ${windowLine(w, group.daysLeft)}${w.plants?.length
      ? ` · ${w.plants.map((p) => `${p.name} ${mwh(p.perDayKwh, 1)}${group.daysLeft > 1 ? ' a day' : ''}`).join(', ')}` : ''}`),
    '',
    'By plant:',
    ...rows.map((r) => r.iex + r.bank + r.solar < 1
      ? `- ${r.name}: nothing at risk`
      : `- ${r.name}: ${mwh(r.iex)} IEX, ${mwh(r.bank)} banked solar, ${mwh(r.solar)} solar left · ${mwh(r.perDay, 1)} more a day to use it`),
    '',
    `Sent by ergOS client view. The figures are projected at the present pace; they are not banked or lapsed yet.`,
  ];

  const li = (s: string) => `<li>${s}</li>`;
  const plantRows = rows.map((r) => r.iex + r.bank + r.solar < 1
    ? `<tr><td>${esc(r.name)}</td><td colspan="4" style="color:#6b7280">Nothing at risk</td></tr>`
    : `<tr><td>${esc(r.name)}</td><td style="text-align:right">${mwh(r.iex)}</td><td style="text-align:right">${mwh(r.bank)}</td>`
      + `<td style="text-align:right">${mwh(r.solar)}</td><td style="text-align:right">${mwh(r.perDay, 1)}</td></tr>`).join('');

  const html = `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#1f2937;font-size:14px;line-height:1.5">
<p style="margin:0 0 8px"><strong>${esc(headline(group))}</strong> ${esc(estimateSentence())}</p>
${lapse ? `<p style="margin:0 0 8px">${esc(lapse)}</p>` : ''}
${solar ? `<p style="margin:0 0 8px;color:#b91c1c">${esc(solar)}</p>` : ''}
<p style="margin:12px 0 4px"><strong>Please increase production in ${esc(windowsLabel)}:</strong></p>
<ul style="margin:0 0 12px;padding-left:20px">${group.windows.map((w) => li(`<strong>${esc(w.label)}</strong>${w.name ? ` (${esc(w.name)})` : ''}: ${esc(windowLine(w, group.daysLeft))}${w.plants?.length
  ? ` · ${esc(w.plants.map((p) => `${p.name} ${mwh(p.perDayKwh, 1)}${group.daysLeft > 1 ? ' a day' : ''}`).join(', '))}` : ''}`)).join('')}</ul>
<p style="margin:12px 0 4px"><strong>By plant</strong> (projected at the month’s end)</p>
<table style="border-collapse:collapse;width:100%;max-width:720px" cellpadding="6" cellspacing="0">
<tr style="background:#f3f4f6;text-align:left"><th>Plant</th><th style="text-align:right">IEX lapses</th><th style="text-align:right">Banked solar lapses</th><th style="text-align:right">Solar left</th><th style="text-align:right">More a day</th></tr>
${plantRows}
</table>
<p style="margin:16px 0 0;color:#6b7280;font-size:12px">Projected at the present pace for ${esc(input.groupName)}. Sent by ergOS client view. ${esc(dayMon(group.monthEnd))} is the month’s last day.</p>
</body></html>`;

  return { subject, text: textLines.join('\n'), html };
}
