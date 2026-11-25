// Key identifiers (labels, not keys) of the online demo; must equal the defaults in
// infra/demo/render-start.sh so the laptop and Vercel demos read the same database alike.
// infra/demo/test checks that they stay equal.
export const DEMO_KEY_ID_DEFAULTS = {
  TOKEN_HMAC_KEY_ID: 'demo-hmac-1',
  ENCRYPTION_KEY_ID: 'demo-enc-1',
  PASSWORD_PEPPER_ID: 'demo-pepper-1',
} as const;
