// Sends IEX billing's emails through Aayuda's own mailbox (Google Workspace by default), by SMTP. Server only.
//   SMTP_USER, SMTP_PASS   the mailbox and its app password (Google: an app password, not the account password)
//   MAIL_FROM              who it is from, e.g. "Aayuda Energy <billing@aayuda.energy>" (default: SMTP_USER)
//   SMTP_HOST, SMTP_PORT   default smtp.gmail.com and 465
//   MAIL_REPLY_TO, MAIL_BCC  optional; MAIL_BCC gets a copy of every email
// IEX_BILLING_MAIL_DIR=/some/folder (a local test copy only; ignored on Vercel) writes each email there as an .eml file
// instead of sending it, so testing never emails anyone.
import 'server-only';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import nodemailer from 'nodemailer';

const testDir = () => (process.env.VERCEL ? '' : (process.env.IEX_BILLING_MAIL_DIR ?? '').trim());
const smtpReady = () => Boolean(process.env.SMTP_USER?.trim() && process.env.SMTP_PASS?.trim());

/** How email goes out here: by SMTP, into a test folder, or not at all. */
export function mailMode(): 'smtp' | 'test folder' | null {
  if (testDir()) return 'test folder';
  return smtpReady() ? 'smtp' : null;
}
export const mailFrom = () => (process.env.MAIL_FROM?.trim() || process.env.SMTP_USER?.trim() || '');

export interface Mail {
  to: string[]; cc: string[]; subject: string; html: string;
  attachments: { filename: string; content: Uint8Array; contentType: string; cid?: string }[];
}

export async function sendMail(m: Mail): Promise<{ messageId: string; where: string }> {
  const msg = {
    from: mailFrom() || 'IEX billing test <test@example.invalid>', to: m.to, cc: m.cc.length ? m.cc : undefined, subject: m.subject, html: m.html,
    replyTo: process.env.MAIL_REPLY_TO?.trim() || undefined, bcc: process.env.MAIL_BCC?.trim() || undefined,
    attachments: m.attachments.map((a) => ({ filename: a.filename, content: Buffer.from(a.content), contentType: a.contentType, cid: a.cid })),
  };
  const dir = testDir();
  if (dir) {
    const t = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' });
    const info = await t.sendMail(msg);
    await mkdir(dir, { recursive: true });
    const file = path.join(path.resolve(dir), `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(3).toString('hex')}.eml`);
    await writeFile(file, info.message as Buffer);
    return { messageId: info.messageId, where: file };
  }
  if (!smtpReady()) throw new Error('email is not set up on this server');
  const port = Number(process.env.SMTP_PORT || 465);
  const t = nodemailer.createTransport({
    host: process.env.SMTP_HOST?.trim() || 'smtp.gmail.com', port, secure: port === 465,
    auth: { user: process.env.SMTP_USER!.trim(), pass: process.env.SMTP_PASS!.trim() },
    connectionTimeout: 20_000, greetingTimeout: 20_000, socketTimeout: 60_000,
  });
  const info = await t.sendMail(msg);
  if (info.rejected?.length) throw new Error(`the mail server refused ${info.rejected.join(', ')}`);
  return { messageId: info.messageId, where: 'smtp' };
}
