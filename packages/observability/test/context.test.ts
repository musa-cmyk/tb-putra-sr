import { describe, expect, it } from 'vitest';
import { currentRequestContext, withRequestContext } from '../src/index.js';

describe('request correlation context', () => {
  it('propagates request and tenant identifiers only inside the request boundary', async () => {
    expect(currentRequestContext()).toBeUndefined();
    await withRequestContext({ requestId: 'request-1', companyId: 'company-1' }, async () => {
      await Promise.resolve();
      expect(currentRequestContext()).toEqual({ requestId: 'request-1', companyId: 'company-1' });
    });
    expect(currentRequestContext()).toBeUndefined();
  });
});
