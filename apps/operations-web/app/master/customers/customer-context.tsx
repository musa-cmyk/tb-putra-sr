'use client';
import { Notice } from '@tbpsr/ui';
import { useSession } from '../../providers';
import { ApiError } from '../../lib/api';
import { useCustomerMessages } from './customer-i18n';
type Messages = ReturnType<typeof useCustomerMessages>;
export function errorMessage(error: unknown, t: Messages) {
  if (!(error instanceof ApiError)) return t.unavailable;
  if (error.fieldErrors.some((e) => e.code === 'CUSTOMER_DUPLICATE_REVIEW_REQUIRED'))
    return t.duplicate;
  if (error.code === 'VERSION_CONFLICT') return t.conflict;
  if (['FORBIDDEN', 'SCOPE_FORBIDDEN', 'RESOURCE_NOT_FOUND'].includes(error.code))
    return t.forbidden;
  if (error.status === 401 || error.code === 'AUTH_SESSION_CHANGED') return t.expired;
  if (['VALIDATION_FAILED', 'DUPLICATE_BUSINESS_KEY'].includes(error.code)) return t.validation;
  return t.unavailable;
}
export function useCustomerContext() {
  const { accessToken, profile } = useSession();
  return {
    ...(accessToken ? { accessToken } : {}),
    ...(profile ? { companyId: profile.session.context.company_id } : {}),
    scope: JSON.stringify([
      profile?.session.id,
      profile?.session.version_no,
      profile?.session.context,
      profile?.permissions,
    ]),
    can: (permission: string) => Boolean(profile?.permissions.includes(permission)),
  };
}
export function CommandError({ error }: { error: unknown }) {
  const t = useCustomerMessages();
  if (!error) return null;
  return (
    <Notice kind="error">
      {errorMessage(error, t)}
      {error instanceof ApiError && error.fieldErrors.length ? (
        <ul>
          {error.fieldErrors.map((e, i) => (
            <li key={i}>
              {e.field}: {e.code ?? 'VALIDATION_FAILED'}
            </li>
          ))}
        </ul>
      ) : null}
    </Notice>
  );
}
