'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Notice, PageShell, StatusBadge } from '@tbpsr/ui';
import Link from 'next/link';
import { useMemo, useRef, useState } from 'react';
import { AppHeader } from '../../../components/app-header';
import { ProductPhotoEditor } from '../../../components/product-photo';
import { Protected } from '../../../components/protected';
import { useSession } from '../../../providers';
import {
  MasterApiError,
  assignBarcode,
  canonicalBarcode,
  canonicalCode,
  canonicalName,
  createProductSku,
  formString,
  getProduct,
  lookupBarcode,
  listProductSkus,
  listSkuUnitRevisions,
  proposeAlternateSkuUnit,
  proposeSkuUnitChange,
  setProductActive,
  setProductSkuActive,
  updateProduct,
  updateProductSku,
  type MasterContext,
  type Product,
  type ProductSku,
  type SkuUnitLineage,
  type Unit,
  type BarcodeAssignment,
} from '../../master-api';
import { useMasterText } from '../../master-i18n';
import { masterErrorMessage } from '../../master-errors';
import {
  ReferenceSelect,
  useProductReferenceScope,
  useReferenceOptions,
} from '../../reference-select';
import { Quantity } from '../../../components/quantity';
import { HeaderActions, IconLink } from '../../../components/tidy';

export function ProductDetailContent({ productId }: { productId: string }) {
  const scope = useProductReferenceScope();
  return <ProductDetailWorkspace key={`${scope}:${productId}`} productId={productId} />;
}

function ProductDetailWorkspace({ productId }: { productId: string }) {
  const scope = useProductReferenceScope();
  const { accessToken, profile } = useSession();
  const t = useMasterText();
  const queryClient = useQueryClient();
  const feedbackRef = useRef<HTMLDivElement>(null);
  const companyId = profile?.session.context.company_id;
  const permissions = profile?.permissions ?? [];
  const context = useMemo<MasterContext | null>(
    () => (accessToken && companyId ? { accessToken, companyId } : null),
    [accessToken, companyId],
  );
  const [editing, setEditing] = useState(false);
  const [creatingSku, setCreatingSku] = useState(false);
  const [selectedSkuId, setSelectedSkuId] = useState<string>();
  const [success, setSuccess] = useState<string>();

  const product = useQuery({
    queryKey: ['master-product', companyId, productId, scope],
    enabled: Boolean(context),
    queryFn: () => getProduct(context!, productId),
  });
  const categories = useReferenceOptions(context, 'category');
  const brands = useReferenceOptions(context, 'brand');
  const units = useReferenceOptions(context, 'unit');
  const skus = useQuery({
    queryKey: ['master-product-skus', companyId, productId, scope],
    enabled: Boolean(context && permissions.includes('master.sku.read')),
    queryFn: () => listProductSkus(context!, productId),
  });
  const selectedSku = skus.data?.items.find((item) => item.id === selectedSkuId) as
    ProductSku | undefined;

  async function refreshAll() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['master-product', companyId, productId] }),
      queryClient.invalidateQueries({ queryKey: ['master-product-skus', companyId, productId] }),
      queryClient.invalidateQueries({ queryKey: ['master-products', companyId] }),
    ]);
  }

  const productMutation = useMutation({
    mutationFn: async (command: { kind: 'update'; form: FormData } | { kind: 'lifecycle' }) => {
      if (!product.data || !context) throw new Error('Product unavailable');
      if (command.kind === 'lifecycle')
        return setProductActive(context, product.data, !product.data.active);
      const form = command.form;
      return updateProduct(context, product.data.id, product.data.version_no, {
        code: canonicalCode(formString(form, 'code')),
        name: canonicalName(formString(form, 'name')),
        alias: canonicalName(formString(form, 'alias')) || null,
        category_id: formString(form, 'category'),
        brand_id: formString(form, 'brand') || null,
        description: formString(form, 'description').trim() || null,
        returnable: form.get('returnable') === 'on',
      });
    },
    onSuccess: async () => {
      setEditing(false);
      setSuccess(t('saved'));
      await refreshAll();
      feedbackRef.current?.focus();
    },
  });
  const skuCreate = useMutation({
    mutationFn: (form: FormData) =>
      createProductSku(context!, productId, {
        sku: canonicalCode(formString(form, 'sku')),
        base_unit_id: formString(form, 'base_unit'),
        sales_enabled: form.get('sales_enabled') === 'on',
        purchase_enabled: form.get('purchase_enabled') === 'on',
      }),
    onSuccess: async (created) => {
      setCreatingSku(false);
      setSelectedSkuId(created.id);
      setSuccess(t('saved'));
      await refreshAll();
      feedbackRef.current?.focus();
    },
  });

  const currentError = productMutation.error ?? skuCreate.error;
  const errorText = currentError ? masterErrorMessage(currentError, t('unavailable'), t) : null;
  const category = categories.data?.items.find((item) => item.id === product.data?.category_id);
  const brand = brands.data?.items.find((item) => item.id === product.data?.brand_id);
  const notFound =
    product.error instanceof MasterApiError && product.error.code === 'RESOURCE_NOT_FOUND';
  const forbidden =
    product.error instanceof MasterApiError &&
    ['FORBIDDEN', 'SCOPE_FORBIDDEN'].includes(product.error.code);

  return (
    <Protected permission="master.product.read">
      <AppHeader />
      <PageShell
        eyebrow="F1-A.7 / MST-01"
        title={product.data?.name ?? t('productDetail')}
        actions={
          <IconLink icon="back" label={t('products')} href={{ pathname: '/master/products' }} />
        }
      >
        <div ref={feedbackRef} tabIndex={-1} className="focus-feedback" aria-live="polite">
          {success ? <Notice kind="success">{success}</Notice> : null}
          {errorText ? <Notice kind="error">{errorText}</Notice> : null}
        </div>
        {product.isLoading ? <div className="loading">{t('loading')}</div> : null}
        {notFound ? <Notice kind="error">{t('notFound')}</Notice> : null}
        {forbidden ? <Notice kind="error">{t('forbidden')}</Notice> : null}
        {product.isError && !notFound && !forbidden ? (
          <Notice kind="error">
            <span>{t('unavailable')}</span>{' '}
            <button className="secondary inline-action" onClick={() => void product.refetch()}>
              {t('retry')}
            </button>
          </Notice>
        ) : null}

        {product.data ? (
          <>
            <section className="card master-section" aria-labelledby="product-heading">
              <div className="master-section-heading">
                <div>
                  <p className="eyebrow">{product.data.code}</p>
                  <h2 id="product-heading">{t('productDetail')}</h2>
                </div>
                <StatusBadge status={product.data.active}>
                  {product.data.active ? t('active') : t('inactive')}
                </StatusBadge>
              </div>
              <ProductPhotoEditor
                product={product.data}
                canEdit={permissions.includes('master.product.update')}
                onChanged={refreshAll}
              />
              {editing ? (
                <ProductEditForm
                  product={product.data}
                  context={context}
                  pending={productMutation.isPending}
                  onCancel={() => setEditing(false)}
                  onSubmit={(form) => productMutation.mutate({ kind: 'update', form })}
                />
              ) : (
                <>
                  <dl className="master-definition-grid">
                    <div>
                      <dt>{t('alias')}</dt>
                      <dd>{product.data.alias || '—'}</dd>
                    </div>
                    <div>
                      <dt>{t('category')}</dt>
                      <dd>{category ? category.name : product.data.category_id}</dd>
                    </div>
                    <div>
                      <dt>{t('brand')}</dt>
                      <dd>{brand ? brand.name : '—'}</dd>
                    </div>
                    <div>
                      <dt>{t('description')}</dt>
                      <dd>{product.data.description || '—'}</dd>
                    </div>
                    <div>
                      <dt>{t('returnable')}</dt>
                      <dd>
                        {product.data.returnable === false ? t('returnableNo') : t('returnableYes')}
                      </dd>
                    </div>
                  </dl>
                  <HeaderActions>
                    {permissions.includes('master.product.update') ? (
                      <button type="button" onClick={() => setEditing(true)}>
                        {t('editProduct')}
                      </button>
                    ) : null}
                    {permissions.includes('master.product.deactivate') ? (
                      <button
                        className={product.data.active ? 'danger' : 'secondary'}
                        type="button"
                        onClick={() => {
                          if (!product.data.active || window.confirm(t('confirmDeactivate')))
                            productMutation.mutate({ kind: 'lifecycle' });
                        }}
                      >
                        {product.data.active ? t('deactivate') : t('activate')}
                      </button>
                    ) : null}
                  </HeaderActions>
                </>
              )}
            </section>

            <section className="card master-section" aria-labelledby="sku-heading">
              <div className="master-section-heading">
                <h2 id="sku-heading">{t('skus')}</h2>
                {permissions.includes('master.sku.create') ? (
                  <button type="button" onClick={() => setCreatingSku(true)}>
                    {t('createSku')}
                  </button>
                ) : null}
              </div>
              {creatingSku ? (
                <SkuCreateForm
                  context={context}
                  pending={skuCreate.isPending}
                  onCancel={() => setCreatingSku(false)}
                  onSubmit={(form) => skuCreate.mutate(form)}
                />
              ) : null}
              {skus.isLoading ? <div className="loading">{t('loading')}</div> : null}
              {skus.data?.items.length === 0 ? <Notice>{t('empty')}</Notice> : null}
              {skus.data?.items.length ? (
                <div className="master-card-list" aria-label={t('skus')}>
                  {skus.data.items.map((sku) => (
                    <button
                      key={sku.id}
                      type="button"
                      className={`master-select-card ${selectedSkuId === sku.id ? 'is-selected' : ''}`}
                      aria-pressed={selectedSkuId === sku.id}
                      onClick={() => setSelectedSkuId(sku.id)}
                    >
                      <strong>{sku.sku}</strong>
                      <span>{sku.barcode ?? t('noBarcode')}</span>
                      <span>{sku.active ? t('active') : t('inactive')}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </section>

            {permissions.includes('master.sku.read') ? <BarcodeLookup context={context!} /> : null}

            {selectedSku ? (
              <SkuWorkspace
                context={context!}
                sku={selectedSku}
                units={units.data?.items ?? []}
                permissions={permissions}
                onChanged={async () => {
                  setSuccess(t('saved'));
                  await refreshAll();
                  await queryClient.invalidateQueries({
                    queryKey: ['master-sku-units', companyId, selectedSku.id],
                  });
                  feedbackRef.current?.focus();
                }}
              />
            ) : skus.data?.items.length ? (
              <Notice>{t('chooseSku')}</Notice>
            ) : null}
          </>
        ) : null}
      </PageShell>
    </Protected>
  );
}

function ProductEditForm({
  product,
  context,
  pending,
  onCancel,
  onSubmit,
}: {
  product: Product;
  context: MasterContext | null;
  pending: boolean;
  onCancel: () => void;
  onSubmit: (form: FormData) => void;
}) {
  const t = useMasterText();
  return (
    <form
      className="form-stack"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(new FormData(event.currentTarget));
      }}
    >
      <p className="tip-text">{t('normalizeHint')}</p>
      <div className="grid">
        <label className="field">
          {t('code')}
          <input name="code" defaultValue={product.code} required />
        </label>
        <label className="field">
          {t('name')}
          <input name="name" defaultValue={product.name} required />
        </label>
        <label className="field">
          {t('alias')}
          <input name="alias" defaultValue={product.alias ?? ''} />
        </label>
        <ReferenceSelect
          context={context}
          kind="category"
          label={t('category')}
          name="category"
          defaultValue={product.category_id}
          required
        />
        <ReferenceSelect
          context={context}
          kind="brand"
          label={t('brand')}
          name="brand"
          defaultValue={product.brand_id ?? ''}
        />
        <label className="field">
          {t('description')}
          <textarea name="description" defaultValue={product.description ?? ''} rows={3} />
        </label>
        <div className="field">
          <label>
            <input
              type="checkbox"
              name="returnable"
              defaultChecked={product.returnable !== false}
              aria-describedby="product-returnable-hint"
            />{' '}
            {t('returnableYes')}
          </label>
          <small className="tip-text" id="product-returnable-hint">
            {t('returnableHint')}
          </small>
        </div>
      </div>
      <div className="page-actions">
        <button disabled={pending} type="submit">
          {t('save')}
        </button>
        <button className="secondary" type="button" onClick={onCancel}>
          {t('cancel')}
        </button>
      </div>
    </form>
  );
}

function SkuCreateForm({
  context,
  pending,
  onCancel,
  onSubmit,
}: {
  context: MasterContext | null;
  pending: boolean;
  onCancel: () => void;
  onSubmit: (form: FormData) => void;
}) {
  const t = useMasterText();
  return (
    <form
      className="master-subform"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(new FormData(event.currentTarget));
      }}
    >
      <p className="tip-text">{t('baseUnitImmutable')}</p>
      <div className="grid">
        <label className="field">
          {t('skuCode')}
          <input name="sku" required autoFocus />
        </label>
        <ReferenceSelect
          context={context}
          kind="unit"
          label={t('baseUnit')}
          name="base_unit"
          activeOnly
          required
        />
        <label className="check-field">
          <input type="checkbox" name="sales_enabled" defaultChecked /> {t('salesEnabled')}
        </label>
        <label className="check-field">
          <input type="checkbox" name="purchase_enabled" defaultChecked /> {t('purchaseEnabled')}
        </label>
      </div>
      <div className="page-actions">
        <button disabled={pending} type="submit">
          {t('save')}
        </button>
        <button className="secondary" type="button" onClick={onCancel}>
          {t('cancel')}
        </button>
      </div>
    </form>
  );
}

function SkuWorkspace({
  context,
  sku,
  units,
  permissions,
  onChanged,
}: {
  context: MasterContext;
  sku: ProductSku;
  units: Pick<Unit, 'id' | 'name'>[];
  permissions: string[];
  onChanged: () => Promise<void>;
}) {
  const t = useMasterText();
  const queryClient = useQueryClient();
  const [edit, setEdit] = useState(false);
  const [proposal, setProposal] = useState<'alternate' | 'supersede' | 'deactivate'>();
  const [revisionId, setRevisionId] = useState<string>();
  const [barcodeTarget, setBarcodeTarget] = useState<{
    type: 'SKU' | 'SKU_UNIT';
    id: string;
    version: number;
  }>();
  const [proposalDocument, setProposalDocument] = useState<{
    id: string;
    documentNo: string;
  }>();
  const lineage = useQuery({
    queryKey: ['master-sku-units', context.companyId, sku.id],
    enabled: permissions.includes('master.sku_unit.read'),
    queryFn: () => listSkuUnitRevisions(context, sku.id),
  });
  const mutation = useMutation({
    mutationFn: async (
      command:
        | { kind: 'edit'; form: FormData }
        | { kind: 'lifecycle' }
        | { kind: 'barcode'; form: FormData }
        | { kind: 'proposal'; form: FormData },
    ) => {
      if (command.kind === 'edit')
        return updateProductSku(context, sku, {
          sku: canonicalCode(formString(command.form, 'sku')),
          sales_enabled: command.form.get('sales_enabled') === 'on',
          purchase_enabled: command.form.get('purchase_enabled') === 'on',
        });
      if (command.kind === 'lifecycle') return setProductSkuActive(context, sku, !sku.active);
      if (command.kind === 'barcode')
        return assignBarcode(
          context,
          barcodeTarget!,
          canonicalBarcode(formString(command.form, 'barcode')),
        );
      const effectiveFrom = new Date(formString(command.form, 'effective_from')).toISOString();
      if (proposal === 'alternate')
        return proposeAlternateSkuUnit(context, sku, {
          unit_id: formString(command.form, 'unit'),
          conversion_to_base: formString(command.form, 'factor'),
          allow_sales: command.form.get('allow_sales') === 'on',
          allow_purchase: command.form.get('allow_purchase') === 'on',
          effective_from: effectiveFrom,
          effective_to: null,
        });
      if (proposal === 'supersede')
        return proposeSkuUnitChange(context, sku, revisionId!, 'supersede', {
          conversion_to_base: formString(command.form, 'factor'),
          allow_sales: command.form.get('allow_sales') === 'on',
          allow_purchase: command.form.get('allow_purchase') === 'on',
          effective_from: effectiveFrom,
          effective_to: null,
        });
      return proposeSkuUnitChange(context, sku, revisionId!, 'deactivate', {
        effective_from: effectiveFrom,
      });
    },
    onSuccess: async (result) => {
      if (result && typeof result === 'object' && 'id' in result && 'document_no' in result)
        setProposalDocument({ id: String(result.id), documentNo: String(result.document_no) });
      setEdit(false);
      setProposal(undefined);
      setBarcodeTarget(undefined);
      await queryClient.invalidateQueries({
        queryKey: ['master-sku-units', context.companyId, sku.id],
      });
      await onChanged();
    },
  });
  const error = mutation.error ? masterErrorMessage(mutation.error, t('unavailable'), t) : null;
  return (
    <section className="card master-section" aria-labelledby="sku-workspace-heading">
      <div className="master-section-heading">
        <div>
          <p className="eyebrow">{t('skuSelected')}</p>
          <h2 id="sku-workspace-heading">{sku.sku}</h2>
        </div>
        <StatusBadge status={sku.active}>{sku.active ? t('active') : t('inactive')}</StatusBadge>
      </div>
      {error ? <Notice kind="error">{error}</Notice> : null}
      {proposalDocument ? (
        <Notice kind="success">
          {t('proposalSent')} {t('approvalDocument')}:{' '}
          <Link href={`/approvals/${proposalDocument.id}`}>{proposalDocument.documentNo}</Link>
        </Notice>
      ) : null}
      <dl className="master-definition-grid">
        <div>
          <dt>{t('baseUnit')}</dt>
          <dd>
            {units.find((item) => item.id === sku.base_unit_id)?.name ?? sku.base_unit_id}
            <br />
            <small>{t('baseUnitImmutable')}</small>
          </dd>
        </div>
        <div>
          <dt>{t('barcode')}</dt>
          <dd>{sku.barcode ?? t('noBarcode')}</dd>
        </div>
        <div>
          <dt>{t('salesEnabled')}</dt>
          <dd>{sku.sales_enabled ? t('active') : t('inactive')}</dd>
        </div>
        <div>
          <dt>{t('purchaseEnabled')}</dt>
          <dd>{sku.purchase_enabled ? t('active') : t('inactive')}</dd>
        </div>
        <div>
          <dt>{t('minimumStock')}</dt>
          <dd>
            {/^0*(\.0*)?$/.test(sku.min_stock_default ?? '0') ? (
              t('minimumUnset')
            ) : (
              <Quantity value={sku.min_stock_default!} />
            )}
            {permissions.includes('inventory.balance.read') &&
            permissions.includes('master.sku.update') ? (
              <>
                {' '}
                <Link href={{ pathname: '/inventory/minimum', query: { q: sku.sku } }}>
                  {t('minimumEdit')}
                </Link>
              </>
            ) : null}
          </dd>
        </div>
        <div>
          <dt>{t('etag')}</dt>
          <dd className="mono">&quot;v{sku.version_no}&quot;</dd>
        </div>
      </dl>
      <div className="page-actions">
        {permissions.includes('master.sku.update') ? (
          <button onClick={() => setEdit(true)}>{t('editSku')}</button>
        ) : null}
        {permissions.includes('master.sku.deactivate') ? (
          <button
            className={sku.active ? 'danger' : 'secondary'}
            onClick={() => mutation.mutate({ kind: 'lifecycle' })}
          >
            {sku.active ? t('deactivate') : t('activate')}
          </button>
        ) : null}
        {permissions.includes('master.sku.update') && !sku.barcode ? (
          <button
            className="secondary"
            onClick={() => setBarcodeTarget({ type: 'SKU', id: sku.id, version: sku.version_no })}
          >
            {t('assignBarcode')}
          </button>
        ) : null}
        {permissions.includes('master.sku_unit.create') ? (
          <button className="secondary" onClick={() => setProposal('alternate')}>
            {t('proposeAlternate')}
          </button>
        ) : null}
      </div>
      {edit ? (
        <form
          className="master-subform"
          onSubmit={(event) => {
            event.preventDefault();
            mutation.mutate({ kind: 'edit', form: new FormData(event.currentTarget) });
          }}
        >
          <label className="field">
            {t('skuCode')}
            <input name="sku" defaultValue={sku.sku} required autoFocus />
          </label>
          <label className="check-field">
            <input type="checkbox" name="sales_enabled" defaultChecked={sku.sales_enabled} />{' '}
            {t('salesEnabled')}
          </label>
          <label className="check-field">
            <input type="checkbox" name="purchase_enabled" defaultChecked={sku.purchase_enabled} />{' '}
            {t('purchaseEnabled')}
          </label>
          <div className="page-actions">
            <button type="submit">{t('save')}</button>
            <button type="button" className="secondary" onClick={() => setEdit(false)}>
              {t('cancel')}
            </button>
          </div>
        </form>
      ) : null}
      {barcodeTarget ? (
        <BarcodeForm
          onCancel={() => setBarcodeTarget(undefined)}
          onSubmit={(form) => mutation.mutate({ kind: 'barcode', form })}
        />
      ) : null}
      {proposal ? (
        <ProposalForm
          kind={proposal}
          context={context}
          onCancel={() => setProposal(undefined)}
          onSubmit={(form) => mutation.mutate({ kind: 'proposal', form })}
        />
      ) : null}
      <ConversionTables
        {...(lineage.data ? { lineage: lineage.data } : {})}
        loading={lineage.isLoading}
        canSupersede={permissions.includes('master.sku_unit.update')}
        canDeactivate={permissions.includes('master.sku_unit.deactivate')}
        canBarcode={permissions.includes('master.sku_unit.update')}
        onSupersede={(id) => {
          setRevisionId(id);
          setProposal('supersede');
        }}
        onDeactivate={(id) => {
          setRevisionId(id);
          setProposal('deactivate');
        }}
        onBarcode={(revision) =>
          setBarcodeTarget({ type: 'SKU_UNIT', id: revision.id, version: revision.version_no })
        }
      />
    </section>
  );
}

function BarcodeLookup({ context }: { context: MasterContext }) {
  const t = useMasterText();
  const [result, setResult] = useState<BarcodeAssignment>();
  const mutation = useMutation({
    mutationFn: (form: FormData) => lookupBarcode(context, formString(form, 'barcode')),
    onSuccess: setResult,
  });
  const error = mutation.error ? masterErrorMessage(mutation.error, t('notFound'), t) : undefined;
  return (
    <section className="card master-section" aria-labelledby="barcode-lookup-heading">
      <div className="master-section-heading">
        <div>
          <h2 id="barcode-lookup-heading">{t('barcodeLookup')}</h2>
          <p className="tip-text">{t('barcodeLookupHint')}</p>
        </div>
      </div>
      <form
        className="filter-form"
        onSubmit={(event) => {
          event.preventDefault();
          setResult(undefined);
          mutation.mutate(new FormData(event.currentTarget));
        }}
      >
        <label className="field">
          {t('barcode')}
          <input name="barcode" required maxLength={64} />
        </label>
        <div className="filter-actions">
          <button type="submit" disabled={mutation.isPending}>
            {t('barcodeLookup')}
          </button>
        </div>
      </form>
      {error ? <Notice kind="error">{error}</Notice> : null}
      {result ? (
        <dl className="master-definition-grid" aria-live="polite">
          <div>
            <dt>{t('barcode')}</dt>
            <dd className="mono">{result.barcode}</dd>
          </div>
          <div>
            <dt>{t('barcodeOwner')}</dt>
            <dd>
              {result.target_type} — <span className="mono">{result.target_id}</span>
            </dd>
          </div>
          <div>
            <dt>{t('associationState')}</dt>
            <dd>{result.association_state}</dd>
          </div>
        </dl>
      ) : null}
    </section>
  );
}

function BarcodeForm({
  onCancel,
  onSubmit,
}: {
  onCancel: () => void;
  onSubmit: (form: FormData) => void;
}) {
  const t = useMasterText();
  return (
    <form
      className="master-subform"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(new FormData(event.currentTarget));
      }}
    >
      <Notice>
        {t('barcodePermanent')} {t('barcodeLeadingZero')}
      </Notice>
      <label className="field">
        {t('barcode')}
        <input name="barcode" inputMode="numeric" required autoFocus />
      </label>
      <div className="page-actions">
        <button type="submit">{t('assignBarcode')}</button>
        <button type="button" className="secondary" onClick={onCancel}>
          {t('cancel')}
        </button>
      </div>
    </form>
  );
}

function ProposalForm({
  kind,
  context,
  onCancel,
  onSubmit,
}: {
  kind: 'alternate' | 'supersede' | 'deactivate';
  context: MasterContext | null;
  onCancel: () => void;
  onSubmit: (form: FormData) => void;
}) {
  const t = useMasterText();
  return (
    <form
      className="master-subform"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(new FormData(event.currentTarget));
      }}
    >
      <Notice>{t('approvalRequired')}</Notice>
      {kind === 'alternate' ? (
        <ReferenceSelect
          context={context}
          kind="unit"
          label={t('unit')}
          name="unit"
          activeOnly
          required
          autoFocus
        />
      ) : null}
      {kind !== 'deactivate' ? (
        <label className="field">
          {t('factor')}
          <input
            name="factor"
            inputMode="decimal"
            pattern="\d{1,11}(\.\d{1,8})?"
            required
            autoFocus={kind !== 'alternate'}
          />
        </label>
      ) : null}
      <label className="field">
        {t('effectiveFrom')}
        <input name="effective_from" type="datetime-local" required />
      </label>
      {kind !== 'deactivate' ? (
        <>
          <label className="check-field">
            <input name="allow_sales" type="checkbox" defaultChecked /> {t('salesEnabled')}
          </label>
          <label className="check-field">
            <input name="allow_purchase" type="checkbox" defaultChecked /> {t('purchaseEnabled')}
          </label>
        </>
      ) : null}
      <div className="page-actions">
        <button type="submit">
          {kind === 'alternate'
            ? t('proposeAlternate')
            : kind === 'supersede'
              ? t('proposeSupersede')
              : t('proposeDeactivate')}
        </button>
        <button className="secondary" type="button" onClick={onCancel}>
          {t('cancel')}
        </button>
      </div>
    </form>
  );
}

function ConversionTables({
  lineage,
  loading,
  canSupersede,
  canDeactivate,
  canBarcode,
  onSupersede,
  onDeactivate,
  onBarcode,
}: {
  lineage?: SkuUnitLineage;
  loading: boolean;
  canSupersede: boolean;
  canDeactivate: boolean;
  canBarcode: boolean;
  onSupersede: (id: string) => void;
  onDeactivate: (id: string) => void;
  onBarcode: (revision: SkuUnitLineage['revisions'][number]) => void;
}) {
  const t = useMasterText();
  if (loading) return <div className="loading">{t('loading')}</div>;
  if (!lineage) return null;
  const effective = lineage.revisions.filter((item) => item.currently_effective);
  const history = lineage.revisions.filter((item) => !item.currently_effective);
  const table = (items: typeof lineage.revisions, actions: boolean) =>
    items.length ? (
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>{t('unit')}</th>
              <th>{t('factor')}</th>
              <th>{t('revision')}</th>
              <th>{t('barcode')}</th>
              <th>{t('effectiveFrom')}</th>
              <th>{t('effectiveTo')}</th>
              <th>{t('salesEnabled')}</th>
              <th>{t('purchaseEnabled')}</th>
              <th>{t('supersedes')}</th>
              <th>{t('status')}</th>
              {actions ? <th>{t('action')}</th> : null}
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.id}>
                <td>
                  {item.unit_code} — {item.unit_name}
                </td>
                <td className="mono">{item.conversion_to_base}</td>
                <td>{item.revision_no}</td>
                <td>{item.barcode ?? t('noBarcode')}</td>
                <td>
                  {new Intl.DateTimeFormat(undefined, {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  }).format(new Date(item.effective_from))}
                </td>
                <td>
                  {item.effective_to
                    ? new Intl.DateTimeFormat(undefined, {
                        dateStyle: 'medium',
                        timeStyle: 'short',
                      }).format(new Date(item.effective_to))
                    : '—'}
                </td>
                <td>{item.allow_sales ? t('active') : t('inactive')}</td>
                <td>{item.allow_purchase ? t('active') : t('inactive')}</td>
                <td className="mono">{item.supersedes_sku_unit_id ?? '—'}</td>
                <td>{item.active ? t('active') : t('inactive')}</td>
                {actions ? (
                  <td>
                    <div className="compact-actions">
                      {item.revision_no > 1 ? (
                        <>
                          {canSupersede ? (
                            <button className="secondary" onClick={() => onSupersede(item.id)}>
                              {t('proposeSupersede')}
                            </button>
                          ) : null}
                          {canDeactivate ? (
                            <button className="danger" onClick={() => onDeactivate(item.id)}>
                              {t('proposeDeactivate')}
                            </button>
                          ) : null}
                        </>
                      ) : null}
                      {canBarcode && !item.barcode ? (
                        <button className="secondary" onClick={() => onBarcode(item)}>
                          {t('assignBarcode')}
                        </button>
                      ) : null}
                    </div>
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    ) : (
      <Notice>{t('noConversions')}</Notice>
    );
  return (
    <div className="conversion-sections">
      <section>
        <h3>{t('effective')}</h3>
        {table(effective, true)}
      </section>
      <section>
        <h3>{t('history')}</h3>
        {table(history, false)}
      </section>
      <section>
        <h3>{t('pending')}</h3>
        {lineage.pending.length ? (
          <ul className="approval-list">
            {lineage.pending.map((item) => (
              <li className="card" key={item.approval_request_id}>
                <Link href={`/approvals/${item.approval_request_id}`}>{item.document_no}</Link> —{' '}
                {item.proposed_change.change_kind} — {item.status}
              </li>
            ))}
          </ul>
        ) : (
          <Notice>{t('empty')}</Notice>
        )}
      </section>
    </div>
  );
}
