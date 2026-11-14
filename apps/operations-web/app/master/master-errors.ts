import { MasterApiError } from './master-api';
import { withErrorTrace } from '../lib/error-feedback';

export function masterErrorMessage(
  error: unknown,
  fallback: string,
  text: (
    key:
      | 'conflict'
      | 'missingApprovalPolicy'
      | 'stateConflict'
      | 'proposalTimePassed'
      | 'forbidden'
      | 'sessionExpired'
      | 'validation'
      | 'duplicateKey'
      | 'barcodePermanent',
  ) => string,
) {
  if (!(error instanceof MasterApiError)) return fallback;
  let message = fallback;
  if (error.code === 'VERSION_CONFLICT') message = text('conflict');
  else if (error.code === 'STATE_CONFLICT') {
    if (error.message === 'No effective approval policy applies')
      message = text('missingApprovalPolicy');
    else if (error.message === 'SKU-unit proposal effective time has passed')
      message = text('proposalTimePassed');
    else message = text('stateConflict');
  } else if (['FORBIDDEN', 'SCOPE_FORBIDDEN'].includes(error.code)) message = text('forbidden');
  else if (
    [
      'AUTHENTICATION_REQUIRED',
      'AUTH_SESSION_CHANGED',
      'AUTH_SESSION_REVOKED',
      'AUTH_ACCESS_TOKEN_EXPIRED',
    ].includes(error.code)
  )
    message = text('sessionExpired');
  else if (error.code === 'VALIDATION_FAILED') message = text('validation');
  else if (error.code === 'DUPLICATE_BUSINESS_KEY') message = text('duplicateKey');
  else if (error.code === 'BARCODE_ALREADY_CLAIMED') message = text('barcodePermanent');
  return withErrorTrace(message, error);
}
