'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { components } from '@tbpsr/api-client';
import { Button, Field, Notice, PageShell, StatusBadge } from '@tbpsr/ui';
import { AppHeader } from '../../../components/app-header';
import { Protected } from '../../../components/protected';
import { apiRequest, ApiError } from '../../../lib/api';
import { withErrorTrace } from '../../../lib/error-feedback';
import { useSession } from '../../../providers';
import { usePublicationText } from '../publication-i18n';
import { whatsappNumber } from '../whatsapp-number';
import { IconButton } from '../../../components/tidy';

type Candidate = components['schemas']['SitePublicationCandidate'];
type State = components['schemas']['SitePublicationRead'];
type Preview = components['schemas']['SitePublicationPreview'];
type CommandResult = components['schemas']['SitePublicationCommandResult'];
type CommandMetadata = components['schemas']['SitePublicationUnpublish'];
type RequestReceipt = components['schemas']['ApprovalRequestCreated'];

function useContext() {
  const { profile, accessToken } = useSession();
  return {
    ...(accessToken ? { accessToken } : {}),
    ...(profile ? { companyId: profile.session.context.company_id } : {}),
    identity: JSON.stringify([
      profile?.session.id,
      profile?.session.version_no,
      profile?.session.context,
      profile?.permissions,
    ]),
    canPreview: Boolean(profile?.permissions.includes('public.site.preview')),
    canPublish: Boolean(profile?.permissions.includes('public.site.publish')),
    canReadApproval: Boolean(profile?.permissions.includes('approval.request.read')),
  };
}

function errorMessage(error: unknown, t: ReturnType<typeof usePublicationText>) {
  if (error instanceof ApiError) {
    if (error.code === 'VERSION_CONFLICT') return t('siteVersion');
    if (['FORBIDDEN', 'SCOPE_FORBIDDEN'].includes(error.code)) return t('siteForbidden');
    if (error.status === 422) return t('siteValidation');
    if (error.status === 409) return withErrorTrace(t('siteConflict'), error);
  }
  return t('siteFailure');
}

/** First use only: a draft to change, so the page does not start with ten empty fields. */
const starter = {
  name: 'TB Putra SR',
  tagline: 'Toko bahan bangunan',
  title: 'Bahan bangunan untuk rumah dan proyek Anda',
  body: 'Lihat barangnya di sini, lalu tanyakan harga dan stok ke toko.',
};
const isFirstUse = (state: State) => !state.publication.configured && !state.settings.length;

function initialCandidate(state: State): Candidate {
  const first = isFirstUse(state) ? starter : null;
  const value = (key: string) => state.settings.find((row) => row.key === key)?.value ?? {};
  const text = (key: string, field: string) => {
    const item = value(key)[field];
    return typeof item === 'string' ? item : null;
  };
  const strings = (key: string, field: string) => {
    const item = value(key)[field];
    return Array.isArray(item)
      ? item.filter((entry): entry is string => typeof entry === 'string')
      : [];
  };
  const mode = text('public_site.price_policy', 'mode');
  const target = text('public_site.hero', 'cta_target');
  return {
    profile: {
      name: text('public_site.profile', 'name') ?? first?.name ?? '',
      tagline: text('public_site.profile', 'tagline') ?? first?.tagline ?? null,
      about: text('public_site.profile', 'about'),
      logo_attachment_id: text('public_site.profile', 'logo_attachment_id'),
      seo_title: text('public_site.profile', 'seo_title'),
      seo_description: text('public_site.profile', 'seo_description'),
    },
    hero: {
      title: text('public_site.hero', 'title') ?? first?.title ?? null,
      body: text('public_site.hero', 'body') ?? first?.body ?? null,
      image_attachment_id: text('public_site.hero', 'image_attachment_id'),
      cta_label: text('public_site.hero', 'cta_label'),
      cta_target: target === '/kontak' || target === '/lokasi' ? target : '/produk',
    },
    contact: {
      phone: text('public_site.contact', 'phone'),
      email: text('public_site.contact', 'email'),
      whatsapp: text('public_site.contact', 'whatsapp'),
    },
    price_policy: {
      mode: mode === 'HIDDEN' || mode === 'SHOW_PRICE' ? mode : 'CONTACT_FOR_PRICE',
      price_list_id: text('public_site.price_policy', 'price_list_id'),
      branch_ids: strings('public_site.price_policy', 'branch_ids'),
    },
    availability_policy: { mode: 'CONTACT_STORE' },
    featured_policy: {
      mode: 'MANUAL',
      product_ids: strings('public_site.featured_policy', 'product_ids'),
    },
    promotion: null,
    analytics: { enabled: false },
  };
}

function Editor({
  state,
  onReload,
  supersedes,
}: {
  state: State;
  onReload: () => Promise<unknown>;
  supersedes?: string;
}) {
  const t = usePublicationText();
  const context = useContext();
  const cache = useQueryClient();
  const [draft, setDraft] = useState<Candidate>(() => initialCandidate(state));
  const [preview, setPreview] = useState<Preview | null>(null);
  const [receipt, setReceipt] = useState<RequestReceipt | null>(null);
  const draftRef = useRef(draft);
  // A revision also catches editing away and back while a response is pending.
  const revision = useRef(0);
  const change = (next: Candidate) => {
    revision.current += 1;
    draftRef.current = next;
    setDraft(next);
    setPreview(null);
    if (!execute.isPending) execute.reset();
  };
  const execute = useMutation({
    mutationFn: async (
      kind: 'preview' | 'publish' | 'unpublish' | 'request-publish' | 'request-unpublish',
    ) => {
      const requestedRevision = revision.current;
      if (kind !== 'preview') {
        const version = (key: State['settings'][number]['key']) =>
          state.settings.find((row) => row.key === key)?.version_no ?? 0;
        const metadata: CommandMetadata = {
          expected_version: state.publication.version_no,
          expected_setting_versions: {
            'public_site.publication': version('public_site.publication'),
            'public_site.profile': version('public_site.profile'),
            'public_site.hero': version('public_site.hero'),
            'public_site.contact': version('public_site.contact'),
            'public_site.price_policy': version('public_site.price_policy'),
            'public_site.availability_policy': version('public_site.availability_policy'),
            'public_site.featured_policy': version('public_site.featured_policy'),
            'public_site.promotion': version('public_site.promotion'),
            'public_site.analytics': version('public_site.analytics'),
          },
        };
        if (kind === 'request-publish' || kind === 'request-unpublish') {
          const response = await apiRequest<RequestReceipt>('/api/v1/publication/site/requests', {
            ...context,
            method: 'POST',
            idempotent: true,
            expectedVersion: state.publication.version_no,
            body: {
              ...metadata,
              action: kind === 'request-publish' ? 'PUBLISH' : 'UNPUBLISH',
              ...(supersedes ? { supersedes_approval_request_id: supersedes } : {}),
              ...(kind === 'request-publish' ? { candidate: draftRef.current } : {}),
            },
          });
          setReceipt(response.data);
          return;
        }
        await apiRequest<CommandResult>(`/api/v1/publication/site/${kind}`, {
          ...context,
          method: 'POST',
          idempotent: true,
          expectedVersion: state.publication.version_no,
          body: kind === 'publish' ? { ...draftRef.current, ...metadata } : metadata,
        });
        setPreview(null);
        await cache.invalidateQueries({ queryKey: ['publication-site', context.identity] });
        return;
      }
      const response = await apiRequest<Preview>('/api/v1/publication/site/preview', {
        ...context,
        method: 'POST',
        body: draftRef.current,
      });
      if (revision.current === requestedRevision) setPreview(response.data);
    },
    onError: () => setPreview(null),
  });
  return (
    <section className="card">
      <h2>{t('siteCandidate')}</h2>
      {supersedes && <Notice>{t('supersedesHint')}</Notice>}
      {isFirstUse(state) && <Notice>{t('siteStarter')}</Notice>}
      {state.settings.some((row) => !row.valid) && (
        <Notice kind="error">{t('invalidSettings')}</Notice>
      )}
      <Field
        id="site-name"
        label={t('siteName')}
        required
        maxLength={160}
        value={draft.profile.name}
        onChange={(event) =>
          change({
            ...draftRef.current,
            profile: { ...draftRef.current.profile, name: event.target.value },
          })
        }
      />
      {(
        [
          ['tagline', t('tagline'), 200],
          ['about', t('about'), 4000],
          ['seo_title', t('seoTitle'), 160],
          ['seo_description', t('seoDescription'), 320],
        ] as const
      ).map(([key, label, maximum]) => (
        <Field
          key={key}
          id={`site-${key}`}
          label={label}
          maxLength={maximum}
          value={draft.profile[key] ?? ''}
          onChange={(event) =>
            change({
              ...draftRef.current,
              profile: { ...draftRef.current.profile, [key]: event.target.value || null },
            })
          }
        />
      ))}
      <h3>{t('hero')}</h3>
      {(
        [
          ['title', t('heroTitle'), 160],
          ['body', t('heroBody'), 500],
        ] as const
      ).map(([key, label, maximum]) => (
        <Field
          key={key}
          id={`site-hero-${key}`}
          label={label}
          maxLength={maximum}
          value={draft.hero[key] ?? ''}
          onChange={(event) =>
            change({
              ...draftRef.current,
              hero: { ...draftRef.current.hero, [key]: event.target.value || null },
            })
          }
        />
      ))}
      <h3>{t('visitorContact')}</h3>
      {(
        [
          ['phone', t('phone'), 32],
          ['email', 'Email', 254],
          ['whatsapp', 'WhatsApp', 32],
        ] as const
      ).map(([key, label, maximum]) => (
        <Field
          key={key}
          id={`site-${key}`}
          label={label}
          maxLength={maximum}
          value={draft.contact[key] ?? ''}
          onChange={(event) =>
            change({
              ...draftRef.current,
              contact: { ...draftRef.current.contact, [key]: event.target.value || null },
            })
          }
          onBlur={(event) => {
            if (key !== 'whatsapp') return;
            const whatsapp = whatsappNumber(event.target.value);
            if (whatsapp !== draftRef.current.contact.whatsapp)
              change({
                ...draftRef.current,
                contact: { ...draftRef.current.contact, whatsapp },
              });
          }}
        />
      ))}
      <p className="tip-text">{t('siteWhatsappHint')}</p>
      <div className="field">
        <label htmlFor="site-price-mode">{t('priceInfo')}</label>
        <select
          id="site-price-mode"
          value={draft.price_policy.mode ?? 'CONTACT_FOR_PRICE'}
          onChange={(event) =>
            change({
              ...draftRef.current,
              price_policy: {
                ...draftRef.current.price_policy,
                mode: event.target.value as 'CONTACT_FOR_PRICE' | 'HIDDEN',
              },
            })
          }
        >
          <option value="CONTACT_FOR_PRICE">{t('contactPrice')}</option>
          <option value="HIDDEN">{t('hidePrices')}</option>
          <option value="SHOW_PRICE" disabled>
            {t('numericPriceUnavailable')}
          </option>
        </select>
      </div>
      <p>{t('unavailableFeatures')}</p>
      <div className="page-actions">
        {context.canPreview && (
          <Button disabled={execute.isPending} onClick={() => execute.mutate('preview')}>
            {t('sitePreview')}
          </Button>
        )}
        {context.canPublish && (
          <>
            <Button
              disabled={execute.isPending || !preview}
              onClick={() => execute.mutate('publish')}
            >
              {t('publishSite')}
            </Button>
            <Button
              className="secondary"
              disabled={execute.isPending || !state.publication.enabled}
              onClick={() => execute.mutate('unpublish')}
            >
              {t('unpublishSite')}
            </Button>
            {state.publication.configured && state.publication.version_no > 0 && (
              <>
                <Button
                  disabled={execute.isPending || !preview}
                  onClick={() => execute.mutate('request-publish')}
                >
                  {t('requestPublish')}
                </Button>
                <Button
                  className="secondary"
                  disabled={execute.isPending || !state.publication.enabled}
                  onClick={() => execute.mutate('request-unpublish')}
                >
                  {t('requestUnpublish')}
                </Button>
              </>
            )}
          </>
        )}
        <IconButton
          icon="refresh"
          label={t('reload')}
          disabled={execute.isPending}
          onClick={() => {
            revision.current += 1;
            setPreview(null);
            execute.reset();
            void onReload();
          }}
        />
      </div>
      {!context.canPreview && <Notice>{t('previewReadOnly')}</Notice>}
      {context.canPublish && <p>{t('approvalHint')}</p>}
      {receipt && (
        <Notice>
          {t('requestPrefix')} {receipt.document_no} {t('requestReceived')}
          {context.canReadApproval && (
            <>
              {' '}
              <Link href={`/approvals/${receipt.id}`}>{t('reviewRequest')}</Link>
            </>
          )}
        </Notice>
      )}
      {execute.isError && <Notice kind="error">{errorMessage(execute.error, t)}</Notice>}
      {preview && (
        <section aria-label={t('sitePreview')}>
          <h3>{t('unsavedSitePreview')}</h3>
          <h4>{preview.name}</h4>
          <p>{preview.tagline}</p>
          <p>{preview.about}</p>
          {preview.seo.title && (
            <p>
              {t('seoTitlePrefix')} {preview.seo.title}
            </p>
          )}
          {preview.seo.description && (
            <p>
              {t('seoDescriptionPrefix')} {preview.seo.description}
            </p>
          )}
          <h4>{preview.hero.title}</h4>
          <p>{preview.hero.body}</p>
          <p>{preview.contact.phone ?? t('noPhone')}</p>
          <p>{preview.contact.email ?? t('noEmail')}</p>
          <p>
            {preview.contact.whatsapp ? `WhatsApp: ${preview.contact.whatsapp}` : t('noWhatsapp')}
          </p>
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

function Content({ supersedes }: { supersedes?: string }) {
  const t = usePublicationText();
  const context = useContext();
  const [reloadRevision, setReloadRevision] = useState(0);
  const [reloading, setReloading] = useState(false);
  const state = useQuery({
    queryKey: ['publication-site', context.identity],
    queryFn: () => apiRequest<State>('/api/v1/publication/site', context),
  });
  const address = state.data?.data.hostname_summary.find(
    (host) => host.active && host.is_primary && host.verification_status === 'VERIFIED',
  )?.hostname;
  return (
    <>
      <AppHeader />
      <PageShell eyebrow={t('catalog')} title={t('site')} help={t('sitePreviewHint')}>
        {state.isPending && (
          <p role="status" className="loading-text">
            {t('loadingSite')}
          </p>
        )}
        {state.isError && <Notice kind="error">{errorMessage(state.error, t)}</Notice>}
        {reloading && (
          <p role="status" className="loading-text">
            {t('reloadingSite')}
          </p>
        )}
        {state.data && !state.isError && !reloading && (
          <>
            <div className="page-actions">
              <StatusBadge tone={state.data.data.publication.enabled ? 'good' : 'off'}>
                {state.data.data.publication.enabled ? t('sitePublished') : t('siteHidden')}
              </StatusBadge>
              {state.data.data.publication.enabled && address && (
                <a
                  className="button-link secondary-link"
                  href={`https://${address}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {t('openCatalog')}
                </a>
              )}
            </div>
            {!state.data.data.publication.enabled && <p>{t('siteSteps')}</p>}
            <Editor
              {...(supersedes ? { supersedes } : {})}
              key={reloadRevision + ':' + JSON.stringify(state.data.data.settings)}
              state={state.data.data}
              onReload={async () => {
                setReloading(true);
                try {
                  const result = await state.refetch();
                  if (!result.isError) setReloadRevision((current) => current + 1);
                  return result;
                } finally {
                  setReloading(false);
                }
              }}
            />
          </>
        )}
      </PageShell>
    </>
  );
}

export function SitePublicationWorkspace({ supersedes }: { supersedes?: string } = {}) {
  const context = useContext();
  return (
    <Protected permission="public.site.read">
      <Content
        key={context.identity + ':' + (supersedes ?? '')}
        {...(supersedes ? { supersedes } : {})}
      />
    </Protected>
  );
}
