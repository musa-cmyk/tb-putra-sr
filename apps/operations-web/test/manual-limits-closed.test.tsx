// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { ApiError } from '../app/lib/api';
import { limitError, limitsNotEnabled } from '../app/master/pricing/manual-limits/limit-feedback';
import type { useLimitMessages } from '../app/master/pricing/manual-limits/limit-i18n';

const messages = { notEnabled: 'belum dibuka', conflict: 'data berubah' } as ReturnType<
  typeof useLimitMessages
>;
const refusal = (code: string) => new ApiError(code, 'x', 'request-1', 409);

describe('NOTICE-01 discount limits closed for this store', () => {
  it('says the feature is closed instead of asking for a reload', () => {
    const error = refusal('DEPENDENCY_UNAVAILABLE');
    expect(limitsNotEnabled(error)).toBe(true);
    expect(limitError(error, messages).text).toBe('belum dibuka');
  });

  it('still reports a real conflict as a conflict', () => {
    const error = refusal('VERSION_CONFLICT');
    expect(limitsNotEnabled(error)).toBe(false);
    expect(limitError(error, messages).text).toContain('data berubah');
  });
});
