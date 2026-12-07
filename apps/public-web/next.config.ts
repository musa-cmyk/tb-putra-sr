import type { NextConfig } from 'next';

// SEC-HDR (roadmap: production hardening): browser security headers on every page. The API sets
// its own (helmet in app.factory). No script CSP here: Next.js needs inline bootstrap scripts, so
// only the framing, plugin, base and form-target directives are pinned. Kept inside this file:
// Next.js compiles next.config.ts alone and cannot load a sibling TypeScript module at runtime.
export const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  {
    key: 'Permissions-Policy',
    value: 'camera=(self), microphone=(), geolocation=(), payment=(), usb=()',
  },
  // Ignored by browsers over plain http (local); one year on https.
  { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
  {
    key: 'Content-Security-Policy',
    value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'",
  },
];
const securityHeaderRoutes = () =>
  Promise.resolve([{ source: '/:path*', headers: securityHeaders.map((h) => ({ ...h })) }]);

const reviewRun = process.env.TBPSR_PUBLIC_CATALOG_REVIEW_RUN;
if (
  reviewRun !== undefined &&
  (!/^catalog-\d{14}$/.test(reviewRun) || process.env.INTERNAL_API_BASE !== 'http://127.0.0.1:4312')
)
  throw new Error('INVALID_PUBLIC_CATALOG_REVIEW_CONFIGURATION');

const config: NextConfig = {
  poweredByHeader: false,
  headers: securityHeaderRoutes,
  experimental: { cpus: 1 },
  ...(reviewRun ? { distDir: `.local/catalog-review/${reviewRun}/next-cache` } : {}),
};
export default config;
