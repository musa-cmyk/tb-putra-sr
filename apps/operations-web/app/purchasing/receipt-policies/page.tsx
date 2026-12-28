'use client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Notice, PageShell, StatusBadge } from '@tbpsr/ui';
import { useState } from 'react';
import { useLocale } from '../../lib/i18n';
import { supplierMessages } from '../supplier-messages';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { useSession } from '../../providers';
import { SkuUnitSelector } from '../purchasing-editor';
import { ApiError } from '../../lib/api';
import { PurchasingNavigation } from '../purchasing-workspace';
import styles from '../purchasing-workspace.module.css';
import {
  purchasingRead,
  purchasingText,
  purchasingCommand,
  purchasingError,
  type PurchasingRow,
} from '../purchasing-api';
import { HeaderActions, IconButton, PageHelp } from '../../components/tidy';

function PolicyWorkspace() {
  const { profile, accessToken } = useSession();
  const { locale, formatDateTime } = useLocale();
  const text = supplierMessages(locale);
  const purchase = text.purchase;
  const context = {
    accessToken: accessToken ?? '',
    companyId: profile?.session.context.company_id ?? '',
    cacheScope: JSON.stringify(profile?.session),
  };
  const [sku, setSku] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<PurchasingRow>();
  const [batch, setBatch] = useState('');
  const [expiry, setExpiry] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [keys] = useState(() => new Map<string, string>());
  const path = `/api/v1/master/skus/${sku.sku_id}/receipt-policies`;
  const policies = useQuery({
    queryKey: ['receipt-policies', context.cacheScope, sku.sku_id],
    enabled: Boolean(
      accessToken &&
      context.companyId &&
      sku.sku_id &&
      profile?.permissions.includes('master.sku_receipt_policy.read'),
    ),
    queryFn: () => purchasingRead<{ items: PurchasingRow[] }>(context, path),
  });
  const command = useMutation({
    mutationFn: ({
      url,
      body,
      method = 'POST',
    }: {
      url: string;
      body: Record<string, unknown>;
      method?: 'POST' | 'PATCH';
    }) => {
      const hash = JSON.stringify({ url, body, method });
      if (!keys.has(hash)) keys.set(hash, crypto.randomUUID());
      return purchasingCommand(
        context,
        url,
        body,
        keys.get(hash)!,
        typeof body.expected_version === 'number' ? body.expected_version : undefined,
        method,
      );
    },
    onSuccess: () => {
      keys.clear();
      setEditing(undefined);
      setBatch('');
      setExpiry('');
      setFrom('');
      setTo('');
      void policies.refetch();
    },
    onError: (error) => {
      if (
        error instanceof ApiError &&
        [
          'VERSION_CONFLICT',
          'STATE_CONFLICT',
          'FORBIDDEN',
          'SCOPE_FORBIDDEN',
          'SCOPE_VIOLATION',
        ].includes(error.code)
      ) {
        setEditing(undefined);
        setBatch('');
        setExpiry('');
        setFrom('');
        setTo('');
        void policies.refetch();
      }
    },
  });
  const can = (action: string) =>
    profile?.permissions.includes(`master.sku_receipt_policy.${action}`);
  return (
    <Protected permission="master.sku_receipt_policy.read">
      <AppHeader />
      <PageShell eyebrow="Master" title={purchase.policyTitle}>
        <div className={styles.workspace}>
          <PurchasingNavigation locale={locale} />
          <PageHelp>{`${purchase.policyNotice} ${purchase.policyScope}`}</PageHelp>
          <div className="card form-grid">
            <SkuUnitSelector
              context={context}
              skuOnly
              value={sku}
              onChange={(field, value) => {
                setSku((previous) => ({ ...previous, [field]: value }));
                setEditing(undefined);
                setBatch('');
                setExpiry('');
                setFrom('');
                setTo('');
              }}
            />
          </div>
          <HeaderActions>
            <IconButton
              icon="refresh"
              label={purchase.reloadPolicy}
              disabled={!sku.sku_id || policies.isFetching || command.isPending}
              onClick={() => void policies.refetch()}
            />
          </HeaderActions>
          {policies.isLoading ? (
            <p role="status" className="loading-text">
              {purchase.loadingPolicy}
            </p>
          ) : null}
          {policies.isError ? (
            <Notice kind="error">{purchasingError(policies.error, locale)}</Notice>
          ) : null}
          {command.isError ? (
            <Notice kind="error">{purchasingError(command.error, locale)}</Notice>
          ) : null}
          {policies.isSuccess && !policies.data.items.length ? (
            <Notice>{purchase.emptyPolicy}</Notice>
          ) : null}
          <ul className="row-list">
            {policies.isSuccess
              ? policies.data.items.map((policy) => (
                  <li key={policy.id}>
                    <dl>
                      <div>
                        <dt>{purchase.batchRequired}</dt>
                        <dd>{policy.batch_required ? purchase.yes : purchase.no}</dd>
                      </div>
                      <div>
                        <dt>{purchase.expiryRequired}</dt>
                        <dd>{policy.expiry_required ? purchase.yes : purchase.no}</dd>
                      </div>
                      <div>
                        <dt>{purchase.effective}</dt>
                        <dd>
                          {formatDateTime(purchasingText(policy.effective_from))} —{' '}
                          {policy.effective_to
                            ? formatDateTime(purchasingText(policy.effective_to))
                            : purchase.noEnd}
                        </dd>
                      </div>
                    </dl>
                    <StatusBadge
                      tone={policy.currently_effective ? 'good' : policy.active ? 'wait' : 'off'}
                    >
                      {policy.currently_effective
                        ? purchase.effective
                        : policy.active
                          ? purchase.notEffective
                          : text.inactive}
                    </StatusBadge>
                    {policy.active && can('update') ? (
                      <button
                        type="button"
                        disabled={command.isPending}
                        onClick={() => {
                          setEditing(policy);
                          setBatch(purchasingText(policy.batch_required));
                          setExpiry(purchasingText(policy.expiry_required));
                          setFrom(purchasingText(policy.effective_from));
                          setTo(purchasingText(policy.effective_to ?? ''));
                        }}
                      >
                        {purchase.editPolicy}
                      </button>
                    ) : null}
                    {policy.active && can('deactivate') ? (
                      <button
                        type="button"
                        disabled={command.isPending}
                        onClick={() =>
                          command.mutate({
                            url: `${path}/${policy.id}/deactivate`,
                            body: { expected_version: policy.version_no },
                          })
                        }
                      >
                        {purchase.deactivatePolicy}
                      </button>
                    ) : null}
                  </li>
                ))
              : null}
          </ul>
          {sku.sku_id && policies.isSuccess && can(editing ? 'update' : 'create') ? (
            <form
              aria-label={purchase.policyForm}
              onSubmit={(event) => {
                event.preventDefault();
                if (![batch, expiry].every((value) => value === 'true' || value === 'false'))
                  return;
                command.mutate({
                  url: editing ? `${path}/${editing.id}` : path,
                  method: editing ? 'PATCH' : 'POST',
                  body: {
                    batch_required: batch === 'true',
                    expiry_required: expiry === 'true',
                    effective_from: from,
                    effective_to: to || null,
                    ...(editing ? { expected_version: editing.version_no } : {}),
                  },
                });
              }}
            >
              <fieldset className="form-grid" disabled={command.isPending}>
                <legend>
                  {editing ? purchase.editExplicitPolicy : purchase.createExplicitPolicy}
                </legend>
                <label className="field">
                  {purchase.batchRequired}
                  <select required value={batch} onChange={(event) => setBatch(event.target.value)}>
                    <option value="">{purchase.chooseDecision}</option>
                    <option value="true">{purchase.yes}</option>
                    <option value="false">{purchase.no}</option>
                  </select>
                </label>
                <label className="field">
                  {purchase.expiryRequired}
                  <select
                    required
                    value={expiry}
                    onChange={(event) => setExpiry(event.target.value)}
                  >
                    <option value="">{purchase.chooseDecision}</option>
                    <option value="true">{purchase.yes}</option>
                    <option value="false">{purchase.no}</option>
                  </select>
                </label>
                <label className="field">
                  {purchase.effectiveFrom}
                  <input
                    required
                    value={from}
                    placeholder="YYYY-MM-DDTHH:mm:ss+07:00"
                    onChange={(event) => setFrom(event.target.value)}
                  />
                </label>
                <label className="field">
                  {purchase.effectiveTo}
                  <input value={to} onChange={(event) => setTo(event.target.value)} />
                </label>
                <button type="submit">{purchase.savePolicy}</button>
                {editing ? (
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      setEditing(undefined);
                      setBatch('');
                      setExpiry('');
                      setFrom('');
                      setTo('');
                    }}
                  >
                    {purchase.cancelPolicy}
                  </button>
                ) : null}
              </fieldset>
            </form>
          ) : null}
        </div>
      </PageShell>
    </Protected>
  );
}
export default function Page() {
  const { profile } = useSession();
  return <PolicyWorkspace key={JSON.stringify(profile?.session)} />;
}
