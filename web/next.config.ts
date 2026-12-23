import type { NextConfig } from 'next';

const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  // microphone: this site only, for Ask Ergos voice input (components/ask/useSpeech.ts); nothing else, no frames
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(self), geolocation=()' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
  {
    key: 'Content-Security-Policy',
    value: [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline'" + (process.env.NODE_ENV === 'development' ? " 'unsafe-eval'" : ''),
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com",
      // client logos (client.logo_url) are hosted outside the app; images only, https only
      "img-src 'self' data: https:",
      "connect-src 'self'",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join('; '),
  },
];

const nextConfig: NextConfig = {
  serverExternalPackages: ['pg'],
  // IEX billing's PDFs read their fonts from disk at run time, so the files must ship with the route that renders them
  outputFileTracingIncludes: {
    '/api/iex-billing': ['./node_modules/@fontsource/noto-sans/files/noto-sans-latin*-{400,600,700}-normal.woff'],
  },
  poweredByHeader: false,
  // Old routes from before the four-destination navigation; query strings carry over.
  async redirects() {
    return [
      { source: '/today', destination: '/energy', permanent: false },
      { source: '/history', destination: '/energy', permanent: false },
      { source: '/iex-prices', destination: '/market/prices', permanent: false },
      { source: '/obligation-reports', destination: '/market/reports', permanent: false },
      // Savings and Billing became one page; old links and bookmarks keep their plant and bill month
      { source: '/savings', destination: '/savings-bill', permanent: false },
      { source: '/billing', destination: '/savings-bill', permanent: false },
    ];
  },
  async headers() {
    return [
      { source: '/:path*', headers: securityHeaders },
      // Allow /savings-bill to embed uploaded DISCOM bill PDFs inline on the same origin.
      {
        source: '/api/electricity-bills/file',
        headers: [
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          {
            key: 'Content-Security-Policy',
            value: "default-src 'self'; frame-ancestors 'self'",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
