import { NextResponse, type NextRequest } from 'next/server';
import { SESSION_COOKIE, verifySession } from './lib/session';

const MONTH_COOKIE = 'ecv_month';
const MONTH_PAGES = new Set(['/', '/energy', '/savings-bill']);

export async function middleware(req: NextRequest) {
  const id = await verifySession(req.cookies.get(SESSION_COOKIE)?.value);
  if (id) {
    const res = NextResponse.next();
    // remember the plant last viewed (?client=&plant=, or plant=all for the group), so pages opened from the menu stay on it;
    // the pages still check access, this only picks a default
    const c = req.nextUrl.searchParams.get('client'), p = req.nextUrl.searchParams.get('plant');
    if (c && p && /^\d+$/.test(c) && /^(\d+|all)$/.test(p) && !req.nextUrl.pathname.startsWith('/api/')) {
      res.cookies.set('ecv_scope', `${c}:${p}`, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/', maxAge: 30 * 86400 });
    }
    // and the bill month picked on the pages that share one (Overview, Energy, Savings & bill), so they open on it too
    const month = req.nextUrl.searchParams.get('month') ?? req.nextUrl.searchParams.get('bill');
    if (month && /^\d{4}-(0[1-9]|1[0-2])$/.test(month) && MONTH_PAGES.has(req.nextUrl.pathname)) {
      res.cookies.set(MONTH_COOKIE, month, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/', maxAge: 30 * 86400 });
    }
    return res;
  }
  const url = req.nextUrl.clone();
  const next = req.nextUrl.pathname + req.nextUrl.search;
  url.pathname = '/login';
  url.search = next && next !== '/' ? `?next=${encodeURIComponent(next)}` : '';
  return NextResponse.redirect(url);
}

export const config = {
  // api/internal/: service-to-service routes that check their own signed token (lib/nl-bill-savings.ts), no cookie
  matcher: ['/((?!login|api/health|api/internal/|_next/|vendor/|favicon\\.ico|favicon\\.svg).*)'],
};
