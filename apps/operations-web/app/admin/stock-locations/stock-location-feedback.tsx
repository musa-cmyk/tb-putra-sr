import { ApiError } from '../../lib/api';
import type { stockLocationMessages } from './stock-location-i18n';

export type Messages =
  (typeof stockLocationMessages)['id-ID'] | (typeof stockLocationMessages)['en-US'];
export type Outcome =
  { kind: 'idle' | 'pending' | 'done' } | { kind: 'error'; message: string; details?: string[] };

export function outcomeFor(error: unknown, t: Messages): Outcome {
  if (!(error instanceof ApiError) || error.status === undefined || error.status >= 500)
    return { kind: 'error', message: t.unknown };
  if (['FORBIDDEN', 'SCOPE_FORBIDDEN'].includes(error.code) || error.status === 404)
    return { kind: 'error', message: t.forbidden };
  if (error.code === 'VERSION_CONFLICT') return { kind: 'error', message: t.stale };
  if (error.fieldErrors.some((f) => f.code === 'APPROVAL_REQUIRED'))
    return { kind: 'error', message: t.approval };
  if (error.fieldErrors.some((f) => f.field === 'code' && f.code === 'NOT_AVAILABLE'))
    return { kind: 'error', message: t.duplicate };
  const blockers = error.fieldErrors
    .map((f) => (f.code ? t.blockers[f.code] : undefined))
    .filter((label): label is string => Boolean(label));
  if (blockers.length) return { kind: 'error', message: t.inUse, details: blockers };
  return { kind: 'error', message: t.failed };
}

export function Feedback({ outcome, success }: { outcome: Outcome; success: string }) {
  if (outcome.kind === 'done')
    return (
      <p role="status" className="muted">
        {success}
      </p>
    );
  if (outcome.kind !== 'error') return null;
  return (
    <div role="alert" className="notice notice-error">
      <p>{outcome.message}</p>
      {outcome.details ? (
        <ul>
          {outcome.details.map((detail) => (
            <li key={detail}>{detail}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
