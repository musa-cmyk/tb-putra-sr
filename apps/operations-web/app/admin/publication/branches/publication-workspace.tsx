'use client';
import { useState, useRef } from 'react';
import Link from 'next/link';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Button, Field, Notice, PageShell } from '@tbpsr/ui';
import { AppHeader } from '../../../components/app-header';
import { Protected } from '../../../components/protected';
import { useSession } from '../../../providers';
import { usePublicationText } from '../publication-i18n';
import { whatsappNumber } from '../whatsapp-number';
import { apiRequest, ApiError } from '../../../lib/api';
import { HeaderActions, IconButton, PageHelp } from '../../../components/tidy';
const days = {
  MONDAY: 'monday',
  TUESDAY: 'tuesday',
  WEDNESDAY: 'wednesday',
  THURSDAY: 'thursday',
  FRIDAY: 'friday',
  SATURDAY: 'saturday',
  SUNDAY: 'sunday',
} as const;
type Day = keyof typeof days;
type Interval = { open: string; close: string };
type Hours = {
  timezone: string;
  weekly: Record<Day, Interval[]>;
  holiday_overrides: Array<{
    date: string;
    closed: boolean;
    label: string;
    intervals?: Interval[];
  }>;
};
const addressFields = {
  line1: 'addressLine',
  village: 'addressVillage',
  district: 'addressDistrict',
  city: 'addressCity',
  province: 'addressProvince',
  postal_code: 'addressPostalCode',
} as const;
type AddressPart = keyof typeof addressFields;
const addressParts = Object.keys(addressFields) as AddressPart[];
type Address = Record<AddressPart, string | null>;
type Candidate = {
  /** Left out until someone edits it, so publishing never rewrites the stored address. */
  address?: Address;
  public_whatsapp: string | null;
  public_map_url: string | null;
  business_hours_json: Hours | null;
};
type State = Candidate & {
  id: string;
  code: string;
  name: string;
  phone: string | null;
  address_json: Record<string, unknown>;
  public_enabled: boolean;
  version_no: number;
};
type Preview = {
  code: string;
  name: string;
  address: Record<string, string | null>;
  phone: string | null;
  whatsapp: string | null;
  map_url: string | null;
  map_point: { latitude: number; longitude: number } | null;
  business_hours: Hours | null;
  opening_status: string;
  preview: true;
};
function useContext() {
  const { profile, accessToken } = useSession();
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
function errorMessage(error: unknown, t: ReturnType<typeof usePublicationText>) {
  if (error instanceof ApiError) {
    if (error.code === 'VERSION_CONFLICT') return t('branchVersion');
    if (['FORBIDDEN', 'SCOPE_FORBIDDEN'].includes(error.code)) return t('branchForbidden');
    if (error.status === 422) return t('branchValidation');
  }
  return t('branchFailure');
}
function storedAddress(value: Record<string, unknown>) {
  return Object.fromEntries(
    addressParts.map((part) => [part, typeof value[part] === 'string' ? value[part] : null]),
  ) as Address;
}
const emptyHours = (): Hours => ({
  timezone: 'Asia/Jakarta',
  weekly: {
    MONDAY: [],
    TUESDAY: [],
    WEDNESDAY: [],
    THURSDAY: [],
    FRIDAY: [],
    SATURDAY: [],
    SUNDAY: [],
  },
  holiday_overrides: [],
});
function Editor({ state, onReload }: { state: State; onReload: () => Promise<unknown> }) {
  const t = usePublicationText();
  const context = useContext(),
    cache = useQueryClient(),
    [draft, setDraft] = useState<Candidate>({
      public_whatsapp: state.public_whatsapp,
      public_map_url: state.public_map_url,
      business_hours_json: state.business_hours_json,
    }),
    [preview, setPreview] = useState<Preview | null>(null);
  const draftRef = useRef(draft);
  const change = (patch: Partial<Candidate>) => {
    const next = { ...draftRef.current, ...patch };
    draftRef.current = next;
    setDraft(next);
    setPreview(null);
  };
  const hours = draft.business_hours_json;
  const address = draft.address ?? storedAddress(state.address_json);
  const setDay = (day: Day, intervals: Interval[]) => {
    if (hours)
      change({ business_hours_json: { ...hours, weekly: { ...hours.weekly, [day]: intervals } } });
  };
  const setHoliday = (index: number, value: Hours['holiday_overrides'][number]) => {
    if (hours)
      change({
        business_hours_json: {
          ...hours,
          holiday_overrides: hours.holiday_overrides.map((current, i) =>
            i === index ? value : current,
          ),
        },
      });
  };
  const execute = useMutation({
    mutationFn: async (kind: 'preview' | 'publish' | 'unpublish') => {
      if (kind === 'preview') {
        const input = draftRef.current,
          identity = JSON.stringify(input);
        const r = await apiRequest<Preview>(`/api/v1/branches/${state.id}/publication/preview`, {
          ...context,
          method: 'POST',
          body: input,
        });
        if (JSON.stringify(draftRef.current) === identity) setPreview(r.data);
        return;
      }
      await apiRequest(`/api/v1/branches/${state.id}/publication/${kind}`, {
        ...context,
        method: 'POST',
        idempotent: true,
        expectedVersion: state.version_no,
        body:
          kind === 'publish'
            ? { ...draft, expected_version: state.version_no }
            : { expected_version: state.version_no },
      });
      setPreview(null);
      await cache.invalidateQueries({ queryKey: ['publication-branch', context.scope, state.id] });
    },
    onError: () => setPreview(null),
  });
  return (
    <section className="card">
      <h2>{state.name}</h2>
      <p>{state.public_enabled ? t('branchPublished') : t('branchHidden')}</p>
      {addressParts.map((part) => (
        <Field
          key={part}
          id={`branch-address-${part}`}
          label={t(addressFields[part])}
          value={address[part] ?? ''}
          maxLength={part === 'line1' ? 240 : part === 'postal_code' ? 16 : 120}
          required={part === 'line1'}
          onChange={(e) => change({ address: { ...address, [part]: e.target.value || null } })}
        />
      ))}
      <p className="tip-text">{t('branchMasterHint')}</p>
      <Field
        id="branch-whatsapp"
        label={t('visitorWhatsapp')}
        value={draft.public_whatsapp ?? ''}
        inputMode="tel"
        onChange={(e) => change({ public_whatsapp: e.target.value || null })}
        onBlur={(e) => {
          const number = whatsappNumber(e.target.value);
          if (number !== draftRef.current.public_whatsapp) change({ public_whatsapp: number });
        }}
      />
      <p className="tip-text">{t('whatsappHint')}</p>
      <Field
        id="branch-map"
        label={t('map')}
        value={draft.public_map_url ?? ''}
        onChange={(e) => change({ public_map_url: e.target.value.trim() || null })}
      />
      <p className="tip-text">{t('mapHint')}</p>
      <label>
        <input
          type="checkbox"
          checked={Boolean(hours)}
          onChange={(e) => change({ business_hours_json: e.target.checked ? emptyHours() : null })}
        />{' '}
        {t('hoursConfigured')}
      </label>
      {!hours ? (
        <p>{t('noHours')}</p>
      ) : (
        <>
          <Field
            id="branch-timezone"
            label={t('timezone')}
            value={hours.timezone}
            onChange={(e) =>
              change({ business_hours_json: { ...hours, timezone: e.target.value } })
            }
          />
          <p className="tip-text">{t('hoursHint')}</p>
          {(Object.keys(days) as Day[]).map((day) => (
            <fieldset key={day}>
              <legend>{t(days[day])}</legend>
              {hours.weekly[day].map((interval, index) => (
                <div className="page-actions" key={index}>
                  <Field
                    id={`branch-${day}-${index}-open`}
                    label={`${t('open')} ${t(days[day])} ${index + 1}`}
                    type="time"
                    value={interval.open}
                    onChange={(e) =>
                      setDay(
                        day,
                        hours.weekly[day].map((value, i) =>
                          i === index ? { ...value, open: e.target.value } : value,
                        ),
                      )
                    }
                  />
                  <Field
                    id={`branch-${day}-${index}-close`}
                    label={`${t('close')} ${t(days[day])} ${index + 1}`}
                    type="time"
                    value={interval.close}
                    onChange={(e) =>
                      setDay(
                        day,
                        hours.weekly[day].map((value, i) =>
                          i === index ? { ...value, close: e.target.value } : value,
                        ),
                      )
                    }
                  />
                  <Button
                    className="secondary"
                    onClick={() =>
                      setDay(
                        day,
                        hours.weekly[day].filter((_, i) => i !== index),
                      )
                    }
                  >
                    {t('deleteRange')} {t(days[day])} {index + 1}
                  </Button>
                </div>
              ))}
              {!hours.weekly[day].length && <p>{t('closed')}</p>}
              <Button
                className="secondary"
                onClick={() => setDay(day, [...hours.weekly[day], { open: '', close: '' }])}
              >
                {t('addRange')} {t(days[day])}
              </Button>
            </fieldset>
          ))}
          <h3>{t('exceptions')}</h3>
          <p className="tip-text">{t('exceptionHint')}</p>
          {hours.holiday_overrides.map((holiday, index) => (
            <div key={index}>
              <Field
                id={`branch-holiday-${index}-date`}
                label={`${t('exceptionDate')} ${index + 1}`}
                type="date"
                value={holiday.date}
                onChange={(e) =>
                  change({
                    business_hours_json: {
                      ...hours,
                      holiday_overrides: hours.holiday_overrides.map((value, i) =>
                        i === index ? { ...value, date: e.target.value } : value,
                      ),
                    },
                  })
                }
              />
              <Field
                id={`branch-holiday-${index}-label`}
                label={`${t('exceptionLabel')} ${index + 1}`}
                value={holiday.label}
                onChange={(e) =>
                  change({
                    business_hours_json: {
                      ...hours,
                      holiday_overrides: hours.holiday_overrides.map((value, i) =>
                        i === index ? { ...value, label: e.target.value } : value,
                      ),
                    },
                  })
                }
              />
              <p>
                {holiday.closed
                  ? t('closed')
                  : holiday.intervals?.map((i) => `${i.open}–${i.close}`).join(', ')}
              </p>
              <label>
                <input
                  type="checkbox"
                  checked={holiday.closed}
                  onChange={(e) =>
                    setHoliday(index, {
                      date: holiday.date,
                      label: holiday.label,
                      closed: e.target.checked,
                      ...(!e.target.checked
                        ? { intervals: holiday.intervals ?? [{ open: '', close: '' }] }
                        : {}),
                    })
                  }
                />{' '}
                {t('closedOnDate')}
              </label>
              {!holiday.closed && (
                <>
                  {(holiday.intervals ?? []).map((interval, range) => (
                    <div className="page-actions" key={range}>
                      <Field
                        id={`branch-holiday-${index}-${range}-open`}
                        label={`${t('openException')} ${index + 1}, ${t('range')} ${range + 1}`}
                        type="time"
                        value={interval.open}
                        onChange={(e) =>
                          setHoliday(index, {
                            ...holiday,
                            intervals: (holiday.intervals ?? []).map((current, i) =>
                              i === range ? { ...current, open: e.target.value } : current,
                            ),
                          })
                        }
                      />
                      <Field
                        id={`branch-holiday-${index}-${range}-close`}
                        label={`${t('closeException')} ${index + 1}, ${t('range')} ${range + 1}`}
                        type="time"
                        value={interval.close}
                        onChange={(e) =>
                          setHoliday(index, {
                            ...holiday,
                            intervals: (holiday.intervals ?? []).map((current, i) =>
                              i === range ? { ...current, close: e.target.value } : current,
                            ),
                          })
                        }
                      />
                      <Button
                        className="secondary"
                        onClick={() =>
                          setHoliday(index, {
                            ...holiday,
                            intervals: holiday.intervals?.filter((_, i) => i !== range) ?? [],
                          })
                        }
                      >
                        {t('deleteExceptionRange')} {index + 1}/{range + 1}
                      </Button>
                    </div>
                  ))}
                  <Button
                    className="secondary"
                    onClick={() =>
                      setHoliday(index, {
                        ...holiday,
                        intervals: [...(holiday.intervals ?? []), { open: '', close: '' }],
                      })
                    }
                  >
                    {t('addExceptionRange')} {index + 1}
                  </Button>
                </>
              )}
              <Button
                className="secondary"
                onClick={() =>
                  change({
                    business_hours_json: {
                      ...hours,
                      holiday_overrides: hours.holiday_overrides.filter((_, i) => i !== index),
                    },
                  })
                }
              >
                {t('deleteException')} {index + 1}
              </Button>
            </div>
          ))}
          <Button
            className="secondary"
            onClick={() =>
              change({
                business_hours_json: {
                  ...hours,
                  holiday_overrides: [
                    ...hours.holiday_overrides,
                    { date: '', closed: true, label: '' },
                  ],
                },
              })
            }
          >
            {t('addException')}
          </Button>
        </>
      )}
      <div className="page-actions">
        {context.can('public.branch.preview') && (
          <Button disabled={execute.isPending} onClick={() => execute.mutate('preview')}>
            {t('branchPreview')}
          </Button>
        )}
        {context.can('public.branch.publish') && (
          <>
            <Button
              disabled={execute.isPending || !preview}
              onClick={() => execute.mutate('publish')}
            >
              {t('publishBranch')}
            </Button>
            <Button
              className="secondary"
              disabled={execute.isPending || !state.public_enabled}
              onClick={() => execute.mutate('unpublish')}
            >
              {t('unpublishBranch')}
            </Button>
          </>
        )}
        <IconButton
          icon="refresh"
          label={t('reload')}
          disabled={execute.isPending}
          onClick={() => {
            setPreview(null);
            void onReload();
          }}
        />
      </div>
      {execute.isError && <Notice kind="error">{errorMessage(execute.error, t)}</Notice>}
      {preview && (
        <section aria-label={t('branchPreview')}>
          <h3>{t('unsavedBranchPreview')}</h3>
          <p>{preview.name}</p>
          <p>{Object.values(preview.address).filter(Boolean).join(', ')}</p>
          <p>{preview.whatsapp ? `WhatsApp: ${preview.whatsapp}` : t('noWhatsapp')}</p>
          {preview.map_url && (
            <>
              <a href={preview.map_url} target="_blank" rel="noopener noreferrer">
                {t('viewMap')}
              </a>
              <p>{preview.map_point ? t('mapShown') : t('mapNotShown')}</p>
            </>
          )}
          <p>
            {preview.opening_status === 'OPEN'
              ? t('openNow')
              : preview.opening_status === 'CLOSED'
                ? t('closedNow')
                : t('contactHours')}
          </p>
        </section>
      )}
    </section>
  );
}
function Content() {
  const t = usePublicationText();
  const context = useContext(),
    [selected, setSelected] = useState('');
  const choices = useQuery({
    queryKey: ['publication-branch-choices', context.scope],
    queryFn: () =>
      apiRequest<{ branches: Array<{ id: string; code: string; name: string }> }>(
        '/api/v1/me/contexts',
        context,
      ),
  });
  const state = useQuery({
    queryKey: ['publication-branch', context.scope, selected],
    enabled: Boolean(selected),
    queryFn: () => apiRequest<State>(`/api/v1/branches/${selected}/publication`, context),
  });
  return (
    <>
      <AppHeader />
      <PageShell eyebrow={t('catalog')} title={t('branches')}>
        <HeaderActions>
          <Link
            className="button-link secondary-link"
            href={{ pathname: '/admin/publication/products' }}
          >
            {t('products')}
          </Link>
        </HeaderActions>
        <PageHelp>{t('branchPreviewHint')}</PageHelp>
        <div className="card field">
          <label htmlFor="publication-branch">{t('chooseBranch')}</label>
          <select
            id="publication-branch"
            value={selected}
            onChange={(e) => setSelected(e.target.value)}
          >
            <option value="">{t('chooseBranch')}</option>
            {choices.data?.data.branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.code} — {b.name}
              </option>
            ))}
          </select>
        </div>
        {choices.isPending && <p>{t('loadingBranches')}</p>}
        {choices.isError && <Notice kind="error">{errorMessage(choices.error, t)}</Notice>}
        {selected && state.isPending && <p>{t('loadingBranch')}</p>}
        {state.isError && <Notice kind="error">{errorMessage(state.error, t)}</Notice>}
        {state.data && (
          <Editor
            key={state.data.data.id + ':' + state.data.data.version_no}
            state={state.data.data}
            onReload={() => state.refetch()}
          />
        )}
      </PageShell>
    </>
  );
}
export function BranchPublicationWorkspace() {
  const t = usePublicationText();
  const context = useContext();
  return (
    <Protected>
      {context.can('public.branch.read') ? (
        <Content key={context.scope} />
      ) : (
        <>
          <AppHeader />
          <PageShell eyebrow={t('catalog')} title={t('branches')}>
            <Notice kind="error">{t('branchReadRequired')}</Notice>
          </PageShell>
        </>
      )}
    </Protected>
  );
}
