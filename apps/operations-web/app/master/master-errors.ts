import { MasterApiError } from './master-api';

export function masterErrorMessage(
  error: unknown,
  fallback: string,
  text: (
    key: 'conflict' | 'missingApprovalPolicy' | 'stateConflict' | 'proposalTimePassed',
  ) => string,
) {
  if (!(error instanceof MasterApiError) || error.code === 'RESOURCE_NOT_FOUND') return fallback;
  if (error.code === 'VERSION_CONFLICT') return text('conflict');
  if (error.code === 'STATE_CONFLICT') {
    if (error.message === 'No effective approval policy applies')
      return text('missingApprovalPolicy');
    if (error.message === 'SKU-unit proposal effective time has passed')
      return text('proposalTimePassed');
    return text('stateConflict');
  }
  return `${error.code}: ${error.message}`;
}
