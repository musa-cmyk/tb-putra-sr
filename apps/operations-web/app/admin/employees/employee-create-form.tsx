'use client';
import { useRef, useState } from 'react';
import { Notice } from '@tbpsr/ui';
import { ApiError } from '../../lib/api';
import { useLocale } from '../../lib/i18n';
import { useSession } from '../../providers';
import { createEmployee, type EmployeeCreated, type EmployeeIntent } from './employee-api';
import { employeeMessages } from './employee-i18n';

const empty = {
  employee_no: '',
  full_name: '',
  employment_status: '',
  branch_id: '',
  phone: '',
  job_title: '',
};
export function EmployeeCreateForm({
  onCreated,
}: {
  onCreated: (employee: EmployeeCreated) => void;
}) {
  const { accessToken, profile } = useSession();
  const { locale } = useLocale();
  const t = employeeMessages[locale];
  const [draft, setDraft] = useState(empty);
  const [intent, setIntent] = useState<EmployeeIntent | null>(null);
  const [state, setState] = useState<
    'idle' | 'pending' | 'unknown' | 'error' | 'duplicate' | 'approval' | 'forbidden' | 'success'
  >('idle');
  const [created, setCreated] = useState<EmployeeCreated | null>(null);
  const pending = useRef(false);
  const [requestId, setRequestId] = useState<string | undefined>();
  const canCreate = Boolean(
    accessToken &&
    profile?.session.context.company_id &&
    profile.permissions.includes('admin.employee.create'),
  );
  const locked = state === 'pending' || state === 'unknown' || state === 'success';
  async function submit() {
    if (pending.current || !canCreate || state === 'success') return;
    const command =
      intent ??
      Object.freeze({
        key: crypto.randomUUID(),
        body: Object.freeze({
          employee_no: draft.employee_no,
          full_name: draft.full_name,
          employment_status: draft.employment_status,
          branch_id: draft.branch_id.trim() || null,
          phone: draft.phone.trim() || null,
          job_title: draft.job_title.trim() || null,
        }),
      });
    setIntent(command);
    pending.current = true;
    setState('pending');
    setRequestId(undefined);
    let receipt: EmployeeCreated;
    try {
      const result = await createEmployee(
        { accessToken: accessToken!, companyId: profile!.session.context.company_id! },
        command,
      );
      receipt = result.data;
    } catch (error) {
      setRequestId(error instanceof ApiError ? error.requestId : undefined);
      if (!(error instanceof ApiError) || error.status === undefined || error.status >= 500) {
        setState('unknown');
        return;
      }
      setIntent(null);
      setState(
        ['FORBIDDEN', 'SCOPE_FORBIDDEN'].includes(error.code)
          ? 'forbidden'
          : error.fieldErrors.some((f) => f.code === 'APPROVAL_REQUIRED')
            ? 'approval'
            : error.fieldErrors.some((f) => f.field === 'employee_no' && f.code === 'NOT_AVAILABLE')
              ? 'duplicate'
              : 'error',
      );
      return;
    } finally {
      pending.current = false;
    }
    // A confirmed creation must not become "unknown" because refreshing a view fails.
    setCreated(receipt);
    setState('success');
    onCreated(receipt);
  }
  if (!canCreate) return null;
  return (
    <section className="card stack">
      <h2>{t.newProfile}</h2>
      <form
        aria-label={t.createForm}
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <fieldset disabled={locked} className="approval-filter-grid">
          {(
            [
              ['employee_no', t.number, 32, true],
              ['full_name', t.name, 160, true],
              ['employment_status', t.status, 24, true],
              ['branch_id', t.branch, 36, false],
              ['phone', t.phone, 32, false],
              ['job_title', t.job, 96, false],
            ] as const
          ).map(([key, label, max, required]) => (
            <div className="field" key={key}>
              <label htmlFor={`employee-create-${key}`}>
                {label}
                {required ? '' : ` (${t.optional})`}
              </label>
              <input
                id={`employee-create-${key}`}
                required={required}
                maxLength={max}
                value={draft[key]}
                {...(key === 'branch_id'
                  ? {
                      pattern:
                        '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}',
                      'aria-describedby': 'employee-branch-help',
                    }
                  : key === 'employment_status'
                    ? { 'aria-describedby': 'employee-status-help' }
                    : {})}
                onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
              />
            </div>
          ))}
        </fieldset>
        <p id="employee-branch-help" className="muted">
          {t.branchHelp}
        </p>
        <p id="employee-status-help" className="muted">
          {t.statusHelp}
        </p>
        {state !== 'success' ? (
          <button type="submit" disabled={state === 'pending'}>
            {state === 'pending' ? t.pending : state === 'unknown' ? t.retrySame : t.create}
          </button>
        ) : null}
        {state === 'unknown' ? (
          <Notice>
            <span role="status">{t.unknown}</span>
          </Notice>
        ) : null}
        {(['error', 'duplicate', 'approval', 'forbidden'] as const).includes(state as 'error') ? (
          <Notice kind="error">
            <span role="alert">{t[state as 'error' | 'duplicate' | 'approval' | 'forbidden']}</span>
          </Notice>
        ) : null}
        {requestId ? <p className="mono">Request ID: {requestId}</p> : null}
        {created && state === 'success' ? (
          <Notice>
            <span role="status">
              {t.created}: {created.employee_no} ({t.version} {created.version_no})
            </span>
            <button
              className="secondary"
              type="button"
              onClick={() => {
                setIntent(null);
                setDraft(empty);
                setCreated(null);
                setState('idle');
              }}
            >
              {t.another}
            </button>
          </Notice>
        ) : null}
      </form>
    </section>
  );
}
