/** Only same-site relative paths are accepted as a post-login destination. */
export function safeNext(next: unknown): string {
  if (typeof next !== 'string' || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return '/';
  try {
    const u = new URL(next, 'http://ecv.local');
    if (u.origin !== 'http://ecv.local' || u.pathname.startsWith('/login') || u.pathname.startsWith('/logout')) return '/';
    // checked again after the URL is tidied: "/.//evil.example" becomes "//evil.example", another site
    const out = u.pathname + u.search;
    return out.startsWith('//') || out.startsWith('/\\') ? '/' : out;
  } catch {
    return '/';
  }
}
