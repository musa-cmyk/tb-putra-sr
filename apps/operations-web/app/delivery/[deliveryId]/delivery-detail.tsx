'use client';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Notice, PageShell, StatusBadge } from '@tbpsr/ui';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { ApiError, apiRequest } from '../../lib/api';
import { useLocale } from '../../lib/i18n';
import { useSession } from '../../providers';
import { deliveryMessages, deliveryStatusLabels, type DeliveryDetail } from '../delivery-read';
import { Quantity } from '../../components/quantity';
import { ItemName, useStockNames } from '../../inventory/stock-lookup';
import { DeliveryDocumentPanel, type DeliveryDocument } from '../delivery-orders';
import { Fold, HeaderActions, IconLink, PageHelp } from '../../components/tidy';

export function DeliveryDetailView({ id }: { id: string }) {
  const { accessToken, profile } = useSession();
  const { locale, formatDateTime } = useLocale();
  const text = deliveryMessages[locale];
  const companyId = profile?.session.context.company_id;
  const enabled = Boolean(
    accessToken && companyId && profile?.permissions.includes('delivery.order.read'),
  );
  const boundary = JSON.stringify([
    profile?.user.id,
    profile?.session,
    profile?.permissions,
    profile?.roles,
    profile?.effective_scopes,
  ]);
  const valid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
    id,
  );
  const query = useQuery({
    queryKey: ['delivery-detail', boundary, companyId, id],
    enabled: enabled && valid,
    retry: false,
    queryFn: () =>
      apiRequest<DeliveryDetail>(`/api/v1/delivery-orders/${encodeURIComponent(id)}`, {
        accessToken: accessToken!,
        companyId: companyId!,
      }),
  });
  const data = enabled && !query.isError && valid ? query.data?.data : undefined;
  const denied =
    query.error instanceof ApiError && ['FORBIDDEN', 'SCOPE_FORBIDDEN'].includes(query.error.code);
  const missing = !valid || (query.error instanceof ApiError && query.error.status === 404);
  const [document, setDocument] = useState<DeliveryDocument | null>(null);
  const names = useStockNames({
    warehouseIds: [data?.source_warehouse_id],
    skuIds: data?.items.map((item) => item.sku_id) ?? [],
  });
  const driver = (employeeId: string) =>
    document?.assignment?.driver_employee_id === employeeId
      ? document.assignment.driver_name
      : (document?.drivers?.find((row) => row.id === employeeId)?.name ?? text.unknownDriver);
  const time = (value: string | null) => (value ? formatDateTime(value, 'medium') : '—');
  return (
    <Protected permission="delivery.order.read">
      <AppHeader />
      <PageShell eyebrow="DLV-03" title={data?.document_no ?? text.detail}>
        <HeaderActions>
          {data ? (
            <StatusBadge status={data.status}>
              {deliveryStatusLabels[locale][data.status]}
            </StatusBadge>
          ) : null}
          <IconLink icon="back" label={text.back} href={{ pathname: '/delivery' }} />
          {data ? (
            <IconLink
              icon="orders"
              label={text.openSale}
              href={{ pathname: `/sales/orders/${data.sales_order_id}` }}
            />
          ) : null}
        </HeaderActions>
        <PageHelp>{text.notice}</PageHelp>
        {query.isFetching ? (
          <p role="status" className="loading-text">
            {text.loading}
          </p>
        ) : null}
        {missing ? (
          <Notice>{text.missing}</Notice>
        ) : query.isError ? (
          <Notice kind="error">
            {denied ? text.forbidden : text.error}
            {!denied ? (
              <button
                className="secondary"
                disabled={query.isFetching}
                type="button"
                onClick={() => void query.refetch()}
              >
                {text.retry}
              </button>
            ) : null}
          </Notice>
        ) : null}
        {data ? (
          <>
            {/* DLV-02b: surat jalan content (recipient, address, invoice) and cancel. */}
            <DeliveryDocumentPanel
              key={`${data.id}:${data.version_no}`}
              id={data.id}
              onDocument={setDocument}
            />
            <Fold title={text.history}>
              <div className="stack">
                <section aria-labelledby="delivery-items">
                  <h2 id="delivery-items">{text.items}</h2>
                  <p className="tip-text">{text.quantityNote}</p>
                  {data.items.length ? (
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>{text.sku}</th>
                            <th className="num">{text.planned}</th>
                            <th className="num">{text.dispatched}</th>
                            <th className="num">{text.delivered}</th>
                            <th className="num">{text.returned}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {data.items.map((item) => (
                            <tr key={item.id}>
                              <td>
                                <ItemName item={names.item(item.sku_id)} id={item.sku_id} />
                              </td>
                              <td className="num">
                                <Quantity value={item.planned_qty_base} />
                              </td>
                              <td className="num">
                                <Quantity value={item.dispatched_qty_base} />
                              </td>
                              <td className="num">
                                <Quantity value={item.delivered_qty_base} />
                              </td>
                              <td className="num">
                                <Quantity value={item.returned_qty_base} />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <Notice>{text.noHistory}</Notice>
                  )}
                </section>
                <section aria-labelledby="delivery-assignments">
                  <h2 id="delivery-assignments">{text.assignments}</h2>
                  {data.assignments.length ? (
                    <ul className="row-list">
                      {data.assignments.map((a) => (
                        <li key={a.id}>
                          <dl>
                            <div>
                              <dt>{text.time}</dt>
                              <dd>{time(a.occurred_at)}</dd>
                            </div>
                            <div>
                              <dt>{text.driver}</dt>
                              <dd>{driver(a.driver_employee_id)}</dd>
                            </div>
                            <div>
                              <dt>{text.vehicle}</dt>
                              <dd>{a.vehicle_reference ?? '—'}</dd>
                            </div>
                            <div>
                              <dt>{text.status}</dt>
                              <dd>
                                {a.unassigned_at
                                  ? `${text.ended}: ${time(a.unassigned_at)}`
                                  : text.active}
                              </dd>
                            </div>
                          </dl>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <Notice>{text.noHistory}</Notice>
                  )}
                </section>
                <section aria-labelledby="delivery-attempts">
                  <h2 id="delivery-attempts">{text.attempts}</h2>
                  <p className="tip-text">{text.podNote}</p>
                  {data.attempts.length ? (
                    <ol className="row-list">
                      {data.attempts.map((a) => (
                        <li key={a.id}>
                          <h3>
                            {text.number} {a.attempt_no}
                          </h3>
                          <dl>
                            <div>
                              <dt>{text.outcome}</dt>
                              <dd>{text.outcomes[a.outcome] ?? a.outcome}</dd>
                            </div>
                            <div>
                              <dt>{text.dispatched}</dt>
                              <dd>{time(a.dispatch_at)}</dd>
                            </div>
                            <div>
                              <dt>{text.completed}</dt>
                              <dd>{time(a.completed_at)}</dd>
                            </div>
                            <div>
                              <dt>{text.pod}</dt>
                              <dd>{a.has_pod ? text.recorded : text.notRecorded}</dd>
                            </div>
                          </dl>
                        </li>
                      ))}
                    </ol>
                  ) : (
                    <Notice>{text.noHistory}</Notice>
                  )}
                </section>
              </div>
            </Fold>
          </>
        ) : null}
      </PageShell>
    </Protected>
  );
}
