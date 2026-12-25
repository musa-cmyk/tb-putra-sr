'use client';
import { useEffect, useRef } from 'react';
import { Notice } from '@tbpsr/ui';
import { ApiError } from '../../../lib/api';
import { withErrorTrace } from '../../../lib/error-feedback';
import type { useLimitMessages } from './limit-i18n';
/** The server keeps this feature closed for this store; it is not a failure of the page. */
export const limitsNotEnabled = (error: unknown) =>
  error instanceof ApiError && error.status === 409 && error.code === 'DEPENDENCY_UNAVAILABLE';
export type LimitFeedback = { text: string; fields?: { id: string; label: string }[] };
export function limitError(
  error: unknown,
  m: ReturnType<typeof useLimitMessages>,
  form: 'create' | 'request' = 'create',
): LimitFeedback {
  if (error instanceof ApiError) {
    if (
      error.status === 401 ||
      ['AUTHENTICATION_REQUIRED', 'AUTH_SESSION_CHANGED'].includes(error.code)
    )
      return { text: withErrorTrace(m.sessionExpired, error) };
    if (error.status === 403 || ['FORBIDDEN', 'SCOPE_FORBIDDEN'].includes(error.code))
      return { text: withErrorTrace(m.forbidden, error) };
    if (limitsNotEnabled(error)) return { text: m.notEnabled };
    if (error.status === 409 || ['VERSION_CONFLICT', 'STATE_CONFLICT'].includes(error.code))
      return { text: withErrorTrace(m.conflict, error) };
    const validation = error.status === 422 || error.code === 'VALIDATION_FAILED';
    const mapping: Record<string, { id: string; label: string }> = {
      scope_id: { id: 'limit-target', label: m.target },
      scope_type: { id: 'limit-scope', label: m.scope },
      allowance_amount: { id: 'limit-amount', label: m.amount },
      effective_from: { id: 'limit-from', label: m.from },
      effective_to: { id: 'limit-to', label: m.to },
      reason:
        form === 'request'
          ? { id: 'limit-request-reason', label: m.requestReason }
          : { id: 'limit-reason', label: m.reason },
    };
    const fields = validation
      ? [...new Set(error.fieldErrors.map((field) => field.field))].flatMap((field) =>
          Object.hasOwn(mapping, field) ? [mapping[field]!] : [],
        )
      : [];
    return {
      text: withErrorTrace(validation ? m.validation : m.unavailable, error),
      ...(fields.length ? { fields } : {}),
    };
  }
  return { text: error instanceof TypeError ? m.offline : m.unavailable };
}
export function LimitErrorSummary({ error }: { error: LimitFeedback | null }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error) ref.current?.focus();
  }, [error]);
  return error ? (
    <div ref={ref} tabIndex={-1}>
      <Notice kind="error">
        {error.text}
        {error.fields?.length ? (
          <ul>
            {error.fields.map((field) => (
              <li key={field.id}>
                <a href={'#' + field.id}>{field.label}</a>
              </li>
            ))}
          </ul>
        ) : null}
      </Notice>
    </div>
  ) : null;
}
