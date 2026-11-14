import { describe, expect, it } from 'vitest';
import { MasterApiError } from '../app/master/master-api';
import { masterErrorMessage } from '../app/master/master-errors';
describe('F1-A conflict guidance', () => {
  const text = (key: string) => key;
  it('retains reload guidance only for version conflicts', () => {
    expect(
      masterErrorMessage(new MasterApiError('VERSION_CONFLICT', 'stale'), 'fallback', text),
    ).toBe('conflict [VERSION_CONFLICT]');
  });
  it('explains missing policy without stale-data guidance', () => {
    expect(
      masterErrorMessage(
        new MasterApiError('STATE_CONFLICT', 'No effective approval policy applies'),
        'fallback',
        text,
      ),
    ).toBe('missingApprovalPolicy [STATE_CONFLICT]');
  });
  it('redacts unknown state messages including SQL and secrets', () => {
    expect(
      masterErrorMessage(
        new MasterApiError('STATE_CONFLICT', 'SQL password=secret'),
        'fallback',
        text,
      ),
    ).toBe('stateConflict [STATE_CONFLICT]');
  });
});
