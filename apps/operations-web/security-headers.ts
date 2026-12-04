// SEC-HDR (roadmap: production hardening): browser security headers on every page. The API sets
// its own (helmet in app.factory). No script CSP here: Next.js needs inline bootstrap scripts, so
// only the framing, plugin, base and form-target directives are pinned.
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
] as const;

export function securityHeaderRoutes() {
  return Promise.resolve([{ source: '/:path*', headers: securityHeaders.map((h) => ({ ...h })) }]);
}
