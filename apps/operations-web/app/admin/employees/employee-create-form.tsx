'use client';
import { useRef, useState } from 'react';
import { Notice } from '@tbpsr/ui';
import { ApiError } from '../../lib/api';
import { useLocale } from '../../lib/i18n';
import { useSession } from '../../providers';
import { createEmployee, type EmployeeCreated, type EmployeeIntent } from './employee-api';
import { employeeMessages } from './employee-i18n';
import { Fold } from '../../components/tidy';
import { usePlaceNames } from '../../lib/place-names';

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
  const places = usePlaceNames();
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
        { accessToken: accessToken!, companyId: profile!.session.context.company_id },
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
    <Fold title={t.newProfile}>
      <form
        aria-label={t.createForm}
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <fieldset disabled={locked} className="form-grid">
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
              {key === 'branch_id' ? (
                <select
                  id="employee-create-branch_id"
                  aria-describedby="employee-branch-help"
                  value={draft.branch_id}
                  onChange={(e) => setDraft({ ...draft, branch_id: e.target.value })}
                >
                  <option value="">{t.unassigned}</option>
                  {places.branches.map((branch) => (
                    <option key={branch.id} value={branch.id}>
                      {branch.name}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id={`employee-create-${key}`}
                  required={required}
                  maxLength={max}
                  value={draft[key]}
                  {...(key === 'employment_status'
                    ? { 'aria-describedby': 'employee-status-help' }
                    : {})}
                  onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
                />
              )}
              {key === 'branch_id' || key === 'employment_status' ? (
                <small
                  className="tip-text"
                  id={key === 'branch_id' ? 'employee-branch-help' : 'employee-status-help'}
                >
                  {key === 'branch_id' ? t.branchHelp : t.statusHelp}
                </small>
              ) : null}
            </div>
          ))}
        </fieldset>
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
    </Fold>
  );
}
