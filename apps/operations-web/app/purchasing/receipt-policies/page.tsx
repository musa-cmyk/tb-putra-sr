'use client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Notice, PageShell } from '@tbpsr/ui';
import { useState } from 'react';
import { useLocale } from '../../lib/i18n';
import { supplierMessages } from '../supplier-messages';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { useSession } from '../../providers';
import { SkuUnitSelector } from '../purchasing-editor';
import { ApiError } from '../../lib/api';
import { PurchasingNavigation, PurchasingMetrics } from '../purchasing-workspace';
import styles from '../purchasing-workspace.module.css';
import {
  purchasingRead,
  purchasingText,
  purchasingCommand,
  purchasingError,
  type PurchasingRow,
} from '../purchasing-api';

function PolicyWorkspace() {
  const { profile, accessToken } = useSession();
  const { locale } = useLocale();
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
          <Notice>{purchase.policyNotice}</Notice>
          <p>{purchase.policyScope}</p>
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
          <button
            className="secondary"
            disabled={!sku.sku_id || policies.isFetching || command.isPending}
            onClick={() => void policies.refetch()}
          >
            {purchase.reloadPolicy}
          </button>
          {policies.isSuccess ? (
            <PurchasingMetrics
              items={[
                { label: purchase.selectedPolicies, value: policies.data.items.length },
                {
                  label: purchase.serverEffective,
                  value: policies.data.items.filter((policy) => policy.currently_effective).length,
                },
              ]}
            />
          ) : null}
          {policies.isLoading ? <p role="status">{purchase.loadingPolicy}</p> : null}
          {policies.isError ? (
            <Notice kind="error">{purchasingError(policies.error, locale)}</Notice>
          ) : null}
          {command.isError ? (
            <Notice kind="error">{purchasingError(command.error, locale)}</Notice>
          ) : null}
          {policies.isSuccess && !policies.data.items.length ? (
            <Notice>{purchase.emptyPolicy}</Notice>
          ) : null}
          <ul className={styles.records}>
            {policies.isSuccess
              ? policies.data.items.map((policy) => (
                  <li className="card" key={policy.id}>
                    v{policy.version_no} · {purchase.batchRequired}{' '}
                    {purchasingText(policy.batch_required)} · {purchase.expiryRequired}{' '}
                    {purchasingText(policy.expiry_required)} ·{' '}
                    {purchasingText(policy.effective_from)} —{' '}
                    {purchasingText(policy.effective_to ?? purchase.noEnd)} ·{' '}
                    {policy.currently_effective
                      ? purchase.effective
                      : policy.active
                        ? purchase.notEffective
                        : text.inactive}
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
              <fieldset disabled={command.isPending}>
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
