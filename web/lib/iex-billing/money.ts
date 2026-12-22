// Money for the ledger: whole paise in integers, never floating rupees. Pure, so node:test can load it.
//
// The database keeps rupees as NUMERIC(14,2). Ledger queries select them as text (amount::text) and turn them into paise
// here, exactly; the app's global numeric-to-float parser is never used for ledger money. Up to ₹9,00,00,00,00,000 fits
// a JavaScript number exactly (Number.MAX_SAFE_INTEGER paise is about ₹90 lakh crore).

export type Paise = number;

const NUMERIC = /^(-?)(\d+)(?:\.(\d{1,2}))?$/;

/** '1292241.01' → 129224101. Throws on anything that isn't a plain decimal with at most 2 places. */
export function paise(text: string | null | undefined): Paise {
  const m = NUMERIC.exec(String(text ?? '').trim());
  if (!m) throw new Error(`not an amount: ${text}`);
  const p = Number(m[2]) * 100 + Number((m[3] ?? '').padEnd(2, '0'));
  if (!Number.isSafeInteger(p)) throw new Error(`amount too large: ${text}`);
  return m[1] && p ? -p : p;
}
export const paiseOrNull = (text: string | null | undefined): Paise | null => (text == null ? null : paise(text));

/** 129224101 → '1292241.01', for the database. */
export function rupeesText(p: Paise): string {
  if (!Number.isSafeInteger(p)) throw new Error(`not whole paise: ${p}`);
  const a = Math.abs(p);
  return `${p < 0 ? '-' : ''}${Math.floor(a / 100)}.${String(a % 100).padStart(2, '0')}`;
}

/** A rupee figure from a report parser (two decimals, as a float) → paise, rounded half away from zero. */
export function fromRupees(r: number): Paise {
  if (!Number.isFinite(r)) throw new Error(`not an amount: ${r}`);
  return Math.sign(r) * Math.round(Math.abs(r) * 100 + 1e-6);
}

/** What someone typed: '1,23,456.7', '₹ 500', '-20' → paise, or null if it isn't an amount. */
export function readRupees(s: string): Paise | null {
  const t = s.replace(/[₹,\s]/g, '').replace(/^Rs\.?/i, '');
  if (!NUMERIC.test(t)) return null;
  try { return paise(t); } catch { return null; }
}

/** 129224101 → '₹12,92,241.01' (Indian grouping). With sign: '−₹500.00'. */
export function inr(p: Paise | null | undefined, opts: { decimals?: boolean } = {}): string {
  if (p == null) return '–';
  const a = Math.abs(p), whole = Math.floor(a / 100).toLocaleString('en-IN');
  const dec = opts.decimals === false ? '' : `.${String(a % 100).padStart(2, '0')}`;
  return `${p < 0 ? '−' : ''}₹${whole}${dec}`;
}

export const sum = (xs: Paise[]): Paise => xs.reduce((a, b) => a + b, 0);

/** Half-up rounding of paise × a rate in percent, e.g. GST 18% on a fee. */
export function pct(p: Paise, ratePct: number): Paise {
  return fromRupees((p * ratePct) / 100 / 100);
}

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen',
  'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
function upTo99(n: number): string { return n < 20 ? ONES[n]! : `${TENS[Math.floor(n / 10)]}${n % 10 ? `-${ONES[n % 10]}` : ''}`; }
function upTo999(n: number): string {
  const h = Math.floor(n / 100), r = n % 100;
  return [h ? `${ONES[h]} Hundred` : '', r ? upTo99(r) : ''].filter(Boolean).join(' ');
}
/** Whole rupees in the Indian system: 4,37,068 → "Four Lakh Thirty-Seven Thousand Sixty-Eight". */
function rupeeWords(n: number): string {
  if (n === 0) return 'Zero';
  const parts: string[] = [];
  const crore = Math.floor(n / 1e7);
  if (crore) parts.push(`${crore >= 1000 ? rupeeWords(crore) : upTo999(crore)} Crore`);
  const lakh = Math.floor((n % 1e7) / 1e5), thousand = Math.floor((n % 1e5) / 1e3), rest = n % 1e3;
  if (lakh) parts.push(`${upTo99(lakh)} Lakh`);
  if (thousand) parts.push(`${upTo99(thousand)} Thousand`);
  if (rest) parts.push(upTo999(rest));
  return parts.join(' ');
}
/** 43706871 → "Rupees Four Lakh Thirty-Seven Thousand Sixty-Eight and Paise Seventy-One Only". A negative amount is in words too. */
export function amountInWords(p: Paise): string {
  if (!Number.isSafeInteger(p)) throw new Error(`not whole paise: ${p}`);
  const a = Math.abs(p), r = Math.floor(a / 100), ps = a % 100;
  return `${p < 0 ? 'Minus ' : ''}Rupees ${rupeeWords(r)}${ps ? ` and Paise ${upTo99(ps)}` : ''} Only`;
}
