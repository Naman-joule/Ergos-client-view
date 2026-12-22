// A refusal from IEX billing, in words for the person who asked. Pure.

export class BillingError extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}

const UNIQUE: Record<string, string> = {
  iex_statement_day_once: 'One of these days is already on another statement. Reload the page.',
  iex_wallet_one_opening: 'There is already an opening balance. Void it first to enter a new one.',
};
const CHECK: Record<string, string> = {
  iex_billing_email_addrs: 'One of the addresses isn’t an email address.',
  iex_billing_email_to: 'Send to 1 to 10 addresses, with at most 10 in CC.',
  iex_billing_email_advance: 'The funding needs an amount and both dates.',
  iex_wallet_receipt: 'A payment received is above zero.',
  iex_wallet_adjustment: 'An adjustment needs an amount and a note on why.',
  iex_wallet_statement: 'Only a payment received can be against a statement.',
};

/** What a database error means to the user, or null if it is a fault to log (the caller then answers 500). */
export function fromDb(e: unknown): BillingError | null {
  const x = e as { code?: string; message?: string; constraint?: string };
  if (typeof x?.message !== 'string') return null;
  if (x.message.startsWith('iex billing: ')) {
    const m = x.message.slice(13);
    return new BillingError(m.charAt(0).toUpperCase() + m.slice(1) + (/[.?!]$/.test(m) ? '' : '.'), x.code === '42501' ? 403 : 409);
  }
  if (x.code === '42501') return new BillingError('Your account doesn’t have the right to do that.', 403);
  if (x.code === '23505') return new BillingError(UNIQUE[x.constraint ?? ''] ?? 'That is already recorded.', 409);
  if (x.code === '23514') return CHECK[x.constraint ?? ''] ? new BillingError(CHECK[x.constraint!]!, 400) : null;
  if (x.code === '40001' || x.code === '40P01') return new BillingError('Someone else was changing the same thing. Try again.', 409);
  return null;
}
