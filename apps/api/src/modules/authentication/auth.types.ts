import type { JsonValue } from '@tbpsr/database';

export interface AccessTokenData extends Record<string, JsonValue> {
  token_type: 'Bearer';
  access_token: string;
  expires_in: number;
  expires_at: string;
  refresh_expires_at: string;
  session_id: string;
  mfa_level: 'NONE' | 'TOTP' | 'RECOVERY';
}

export interface MfaChallengeData extends Record<string, JsonValue> {
  challenge_id: string;
  challenge_token: string;
  allowed_methods: ('TOTP' | 'RECOVERY')[];
  expires_at: string;
}

export interface AuthFlowResult {
  status: 200 | 202;
  data: AccessTokenData | MfaChallengeData;
  refreshToken?: string;
  csrfToken?: string;
}

export interface InternalAuthError {
  error: true;
  status: number;
  code: string;
  message: string;
}

export function isInternalAuthError(value: object): value is InternalAuthError {
  return 'error' in value && value.error === true;
}
