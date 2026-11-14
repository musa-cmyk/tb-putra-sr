'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Notice, PageShell, StatusBadge } from '@tbpsr/ui';
import Link from 'next/link';
import { useMemo, useRef, useState, type FormEvent } from 'react';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { useSession } from '../../providers';
import {
  MasterApiError,
  canonicalCode,
  canonicalName,
  createReference,
  formString,
  listBrands,
  listCategories,
  listUnits,
  setReferenceActive,
  updateReference,
  type Brand,
  type Category,
  type MasterContext,
  type ReferenceKind,
  type Unit,
} from '../master-api';
import { useMasterText } from '../master-i18n';
import { masterErrorMessage } from '../master-errors';

type ReferenceItem = Category | Brand | Unit;
type ReferenceView = {
  kind: ReferenceKind;
  search: string;
  active: '' | 'true' | 'false';
  cursors: string[];
};

const permissionsByKind = {
  category: 'master.category',
  brand: 'master.brand',
  unit: 'master.unit',
} as const;

export function ReferenceMasterContent() {
  const { accessToken, profile } = useSession();
  const scope = JSON.stringify([
    Boolean(accessToken),
    profile?.user?.id,
    profile?.session.id,
    profile?.session.context,
    profile?.permissions,
  ]);
  return <ReferenceWorkspace key={scope} scope={scope} />;
}

function ReferenceWorkspace({ scope }: { scope: string }) {
  const { accessToken, profile } = useSession();
  const t = useMasterText();
  const queryClient = useQueryClient();
  const companyId = profile?.session.context.company_id;
  const context = useMemo<MasterContext | null>(
    () => (accessToken && companyId ? { accessToken, companyId } : null),
    [accessToken, companyId],
  );
  const permissions = profile?.permissions ?? [];
  const allowedKinds = (['category', 'brand', 'unit'] as const).filter((candidate) =>
    permissions.includes(`${permissionsByKind[candidate]}.read`),
  );
  const [view, setView] = useState<ReferenceView>({
    kind: allowedKinds[0] ?? 'category',
    search: '',
    active: '',
    cursors: [],
  });
  const { kind, search, active } = view;
  const cursor = view.cursors.at(-1);
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<ReferenceItem>();
  const feedbackRef = useRef<HTMLDivElement>(null);
  const canRead = permissions.includes(`${permissionsByKind[kind]}.read`);

  const references = useQuery<{ items: ReferenceItem[]; nextCursor: string | null }>({
    queryKey: ['master-references', companyId, scope, kind, search, active, cursor],
    enabled: Boolean(context && canRead),
    queryFn: async () => {
      const filters = {
        ...(cursor ? { cursor } : {}),
        ...(search.trim() ? { search: search.trim() } : {}),
        ...(active ? { active: active === 'true' } : {}),
      };
      if (kind === 'category') return listCategories(context!, filters);
      if (kind === 'brand') return listBrands(context!, filters);
      return listUnits(context!, filters);
    },
  });
  const categories = useQuery({
    queryKey: ['master-reference-category-options', companyId],
    enabled: Boolean(context),
    queryFn: () => listCategories(context!),
  });

  const mutation = useMutation({
    mutationFn: async (
      command: { type: 'save'; form: FormData } | { type: 'lifecycle'; item: ReferenceItem },
    ) => {
      if (!context) throw new Error('Context unavailable');
      if (command.type === 'lifecycle')
        return setReferenceActive(context, kind, command.item, !command.item.active);
      const body = referenceBody(kind, command.form);
      return editing
        ? updateReference(context, kind, editing, body)
        : createReference(context, kind, body);
    },
    onSuccess: async () => {
      setShowForm(false);
      setEditing(undefined);
      await queryClient.invalidateQueries({ queryKey: ['master-references', companyId] });
      await queryClient.invalidateQueries({
        queryKey: ['master-reference-category-options', companyId],
      });
      feedbackRef.current?.focus();
    },
  });

  const prefix = permissionsByKind[kind];
  const canCreate = permissions.includes(`${prefix}.create`);
  const canUpdate = permissions.includes(`${prefix}.update`);
  const canLifecycle = permissions.includes(`${prefix}.deactivate`);
  const error = mutation.error instanceof MasterApiError ? mutation.error : null;
  const rows = context && canRead && !references.isError ? references.data?.items : undefined;
  const nextCursor = references.data?.nextCursor;
  const pagingDisabled = !context || !canRead || references.isFetching;

  return (
    <PageShell
      eyebrow="F1-A.7 / MST-01"
      title={t('references')}
      actions={
        <Link className="button-link secondary" href={{ pathname: '/master/products' }}>
          {t('products')}
        </Link>
      }
    >
      <div ref={feedbackRef} tabIndex={-1} className="focus-feedback" aria-live="polite">
        {mutation.isSuccess ? <Notice kind="success">{t('saved')}</Notice> : null}
        {mutation.isError ? (
          <Notice kind="error">{masterErrorMessage(error, t('unavailable'), t)}</Notice>
        ) : null}
      </div>
      <div className="master-tabs" role="tablist" aria-label={t('referenceData')}>
        {allowedKinds.map((tab) => (
          <button
            key={tab}
            type="button"
            role="tab"
            aria-selected={kind === tab}
            className={kind === tab ? undefined : 'secondary'}
            onClick={() => {
              setView((current) => ({ ...current, kind: tab, cursors: [] }));
              setShowForm(false);
              setEditing(undefined);
            }}
          >
            {t(tab === 'category' ? 'categories' : tab === 'brand' ? 'brands' : 'units')}
          </button>
        ))}
      </div>
      {allowedKinds.length === 0 ? <Notice kind="error">{t('forbidden')}</Notice> : null}
      <section className="card master-filters">
        <div className="master-filter-grid compact">
          <label className="field">
            {t('search')}
            <input
              value={search}
              onChange={(event) =>
                setView((current) => ({ ...current, search: event.target.value, cursors: [] }))
              }
            />
          </label>
          <label className="field">
            {t('status')}
            <select
              value={active}
              onChange={(event) =>
                setView((current) => ({
                  ...current,
                  active: event.target.value as typeof active,
                  cursors: [],
                }))
              }
            >
              <option value="">{t('allStatuses')}</option>
              <option value="true">{t('active')}</option>
              <option value="false">{t('inactive')}</option>
            </select>
          </label>
        </div>
        {canCreate ? (
          <button
            type="button"
            onClick={() => {
              setEditing(undefined);
              setShowForm(true);
            }}
          >
            {t('createReference')}
          </button>
        ) : null}
      </section>
      {showForm ? (
        <ReferenceForm
          kind={kind}
          {...(editing ? { item: editing } : {})}
          categories={categories.data?.items ?? []}
          pending={mutation.isPending}
          onCancel={() => {
            setShowForm(false);
            setEditing(undefined);
          }}
          onSubmit={(form) => mutation.mutate({ type: 'save', form })}
        />
      ) : null}
      <section
        className="master-results"
        role="tabpanel"
        aria-live="polite"
        aria-busy={references.isFetching}
      >
        {references.isFetching ? <div className="loading">{t('loading')}</div> : null}
        {references.isError ? (
          <Notice kind="error">
            {t('unavailable')}{' '}
            <button
              type="button"
              className="secondary"
              disabled={pagingDisabled}
              onClick={() => void references.refetch()}
            >
              {t('retry')}
            </button>
          </Notice>
        ) : null}
        {rows?.length === 0 ? (
          <Notice>{search || active ? t('filteredEmpty') : t('empty')}</Notice>
        ) : null}
        {rows?.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{t('code')}</th>
                  <th>{t('name')}</th>
                  {kind === 'unit' ? (
                    <>
                      <th>{t('dimension')}</th>
                      <th>{t('decimalScale')}</th>
                    </>
                  ) : null}
                  <th>{t('status')}</th>
                  <th>{t('version')}</th>
                  <th>{t('action')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((item) => (
                  <tr key={item.id}>
                    <td className="mono">{item.code}</td>
                    <td>{item.name}</td>
                    {kind === 'unit' && 'dimension' in item ? (
                      <>
                        <td>{item.dimension}</td>
                        <td>{item.decimal_scale}</td>
                      </>
                    ) : null}
                    <td>
                      <StatusBadge>{item.active ? t('active') : t('inactive')}</StatusBadge>
                    </td>
                    <td>v{item.version_no}</td>
                    <td>
                      <div className="compact-actions">
                        {canUpdate ? (
                          <button
                            className="secondary"
                            onClick={() => {
                              setEditing(item);
                              setShowForm(true);
                            }}
                          >
                            {t('editReference')}
                          </button>
                        ) : null}
                        {canLifecycle ? (
                          <button
                            className={item.active ? 'danger' : 'secondary'}
                            onClick={() => mutation.mutate({ type: 'lifecycle', item })}
                          >
                            {item.active ? t('deactivate') : t('activate')}
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        {context && canRead ? (
          <div className="page-actions">
            <button
              type="button"
              className="secondary"
              disabled={pagingDisabled || view.cursors.length === 0}
              onClick={() =>
                setView((current) => ({ ...current, cursors: current.cursors.slice(0, -1) }))
              }
            >
              {t('previous')}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={pagingDisabled || references.isError || !nextCursor}
              onClick={() => {
                if (nextCursor)
                  setView((current) => ({ ...current, cursors: [...current.cursors, nextCursor] }));
              }}
            >
              {t('next')}
            </button>
          </div>
        ) : null}
      </section>
    </PageShell>
  );
}

function referenceBody(kind: ReferenceKind, form: FormData) {
  const common = {
    code: canonicalCode(formString(form, 'code')),
    name: canonicalName(formString(form, 'name')),
  };
  if (kind === 'category') return { ...common, parent_id: formString(form, 'parent') || null };
  if (kind === 'brand')
    return { ...common, description: formString(form, 'description').trim() || null };
  return {
    ...common,
    dimension: canonicalCode(formString(form, 'dimension')),
    decimal_scale: Number(form.get('decimal_scale')),
  };
}

function ReferenceForm({
  kind,
  item,
  categories,
  pending,
  onCancel,
  onSubmit,
}: {
  kind: ReferenceKind;
  item?: ReferenceItem;
  categories: Category[];
  pending: boolean;
  onCancel: () => void;
  onSubmit: (form: FormData) => void;
}) {
  const t = useMasterText();
  return (
    <section className="card master-editor" aria-labelledby="reference-form-heading">
      <h2 id="reference-form-heading">{item ? t('editReference') : t('createReference')}</h2>
      <p className="muted">{t('normalizeHint')}</p>
      <form
        className="form-stack"
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          onSubmit(new FormData(event.currentTarget));
        }}
      >
        <div className="grid">
          <label className="field">
            {t('code')}
            <input name="code" defaultValue={item?.code ?? ''} required autoFocus />
          </label>
          <label className="field">
            {t('name')}
            <input name="name" defaultValue={item?.name ?? ''} required />
          </label>
          {kind === 'category' ? (
            <label className="field">
              {t('parentCategory')}
              <select
                name="parent"
                defaultValue={item && 'parent_id' in item ? (item.parent_id ?? '') : ''}
              >
                <option value="">{t('none')}</option>
                {categories
                  .filter((category) => category.id !== item?.id)
                  .map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.code} — {category.name}
                    </option>
                  ))}
              </select>
            </label>
          ) : null}
          {kind === 'brand' ? (
            <label className="field">
              {t('description')}
              <textarea
                name="description"
                rows={3}
                defaultValue={item && 'description' in item ? (item.description ?? '') : ''}
              />
            </label>
          ) : null}
          {kind === 'unit' ? (
            <>
              <label className="field">
                {t('dimension')}
                <input
                  name="dimension"
                  required
                  defaultValue={item && 'dimension' in item ? item.dimension : ''}
                />
              </label>
              <label className="field">
                {t('decimalScale')}
                <input
                  name="decimal_scale"
                  type="number"
                  min={0}
                  max={4}
                  required
                  defaultValue={item && 'decimal_scale' in item ? item.decimal_scale : 0}
                />
              </label>
            </>
          ) : null}
        </div>
        <div className="page-actions">
          <button type="submit" disabled={pending}>
            {t('save')}
          </button>
          <button type="button" className="secondary" onClick={onCancel}>
            {t('cancel')}
          </button>
        </div>
      </form>
    </section>
  );
}

export default function ReferenceMasterPage() {
  return (
    <Protected>
      <AppHeader />
      <ReferenceMasterContent />
    </Protected>
  );
}
