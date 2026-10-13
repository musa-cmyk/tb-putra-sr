'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { components } from '@tbpsr/api-client';
import { Button, Field, Notice, PageShell } from '@tbpsr/ui';
import { AppHeader } from '../../../components/app-header';
import { Protected } from '../../../components/protected';
import { apiRequest, ApiError } from '../../../lib/api';
import { useSession } from '../../../providers';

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

function errorMessage(error: unknown) {
  if (error instanceof ApiError) {
    if (error.code === 'VERSION_CONFLICT')
      return 'Pengaturan berubah. Muat ulang dan buat pratinjau kembali.';
    if (['FORBIDDEN', 'SCOPE_FORBIDDEN'].includes(error.code))
      return 'Izin atau cakupan perusahaan tidak mengizinkan tindakan ini.';
    if (error.status === 422)
      return 'Isian belum sah. Periksa nama, teks, email, dan nomor WhatsApp.';
    if (error.status === 409) return error.message;
  }
  return 'Informasi belum berhasil dimuat. Coba muat ulang.';
}

function initialCandidate(state: State): Candidate {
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
      name: text('public_site.profile', 'name') ?? '',
      tagline: text('public_site.profile', 'tagline'),
      about: text('public_site.profile', 'about'),
      logo_attachment_id: text('public_site.profile', 'logo_attachment_id'),
      seo_title: text('public_site.profile', 'seo_title'),
      seo_description: text('public_site.profile', 'seo_description'),
    },
    hero: {
      title: text('public_site.hero', 'title'),
      body: text('public_site.hero', 'body'),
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
      <h2>Calon tampilan situs</h2>
      {supersedes && (
        <Notice>
          Pengajuan baru akan ditautkan ke pengajuan sebelumnya yang dikembalikan atau ditolak.
          Tinjau konfigurasi terkini dan buat pratinjau sebelum mengajukan.
        </Notice>
      )}
      {state.settings.some((row) => !row.valid) && (
        <Notice kind="error">
          Ada pengaturan tersimpan yang tidak sah. Nilainya tidak dimuat ke formulir.
        </Notice>
      )}
      <Field
        id="site-name"
        label="Nama situs"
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
          ['tagline', 'Kalimat pengenal', 200],
          ['about', 'Tentang toko', 4000],
          ['seo_title', 'Judul halaman', 160],
          ['seo_description', 'Deskripsi halaman', 320],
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
      <h3>Bagian pembuka</h3>
      {(
        [
          ['title', 'Judul pembuka', 160],
          ['body', 'Teks pembuka', 500],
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
      <h3>Kontak pengunjung</h3>
      {(
        [
          ['phone', 'Telepon', 32],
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
        />
      ))}
      <p>
        Gunakan nomor WhatsApp internasional, misalnya awalan 62, tanpa spasi atau tanda hubung.
        Pratinjau tidak mengirim pesan.
      </p>
      <label htmlFor="site-price-mode">Informasi harga</label>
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
        <option value="CONTACT_FOR_PRICE">Hubungi toko untuk harga</option>
        <option value="HIDDEN">Sembunyikan informasi harga</option>
        <option value="SHOW_PRICE" disabled>
          Harga angka — konfigurasi belum siap
        </option>
      </select>
      <p>
        Ketersediaan diarahkan ke toko. Gambar, promosi, dan analitik belum tersedia pada tahap ini.
      </p>
      <div className="page-actions">
        {context.canPreview && (
          <Button disabled={execute.isPending} onClick={() => execute.mutate('preview')}>
            Pratinjau situs
          </Button>
        )}
        {context.canPublish && (
          <>
            <Button
              disabled={execute.isPending || !preview}
              onClick={() => execute.mutate('publish')}
            >
              Terbitkan situs
            </Button>
            <Button
              className="secondary"
              disabled={execute.isPending || !state.publication.enabled}
              onClick={() => execute.mutate('unpublish')}
            >
              Tarik situs
            </Button>
            {state.publication.configured && state.publication.version_no > 0 && (
              <>
                <Button
                  disabled={execute.isPending || !preview}
                  onClick={() => execute.mutate('request-publish')}
                >
                  Ajukan penerbitan
                </Button>
                <Button
                  className="secondary"
                  disabled={execute.isPending || !state.publication.enabled}
                  onClick={() => execute.mutate('request-unpublish')}
                >
                  Ajukan penarikan
                </Button>
              </>
            )}
          </>
        )}
        <Button
          className="secondary"
          disabled={execute.isPending}
          onClick={() => {
            revision.current += 1;
            setPreview(null);
            execute.reset();
            void onReload();
          }}
        >
          Muat ulang
        </Button>
      </div>
      {!context.canPreview && (
        <Notice>Anda dapat membaca pengaturan, tetapi belum memiliki izin pratinjau.</Notice>
      )}
      {context.canPublish && (
        <p>
          Jika persetujuan diwajibkan, gunakan pengajuan. Isi publik tetap berlaku sampai pemeriksa
          independen menyetujui. Perubahan isi setelah diajukan memerlukan pengajuan baru.
        </p>
      )}
      {receipt && (
        <Notice>
          Pengajuan {receipt.document_no} diterima dan menunggu pemeriksaan. Situs belum berubah.
          {context.canReadApproval && (
            <>
              {' '}
              <Link href={`/approvals/${receipt.id}`}>Tinjau pengajuan</Link>
            </>
          )}
        </Notice>
      )}
      {execute.isError && <Notice kind="error">{errorMessage(execute.error)}</Notice>}
      {preview && (
        <section aria-label="Pratinjau situs">
          <h3>Pratinjau situs — belum disimpan</h3>
          <h4>{preview.name}</h4>
          <p>{preview.tagline}</p>
          <p>{preview.about}</p>
          {preview.seo.title && <p>Judul halaman: {preview.seo.title}</p>}
          {preview.seo.description && <p>Deskripsi halaman: {preview.seo.description}</p>}
          <h4>{preview.hero.title}</h4>
          <p>{preview.hero.body}</p>
          <p>{preview.contact.phone ?? 'Telepon belum ditetapkan'}</p>
          <p>{preview.contact.email ?? 'Email belum ditetapkan'}</p>
          <p>
            {preview.contact.whatsapp
              ? `WhatsApp: ${preview.contact.whatsapp}`
              : 'WhatsApp belum ditetapkan'}
          </p>
          <p>
            {preview.opening_status === 'OPEN'
              ? 'Buka sekarang'
              : preview.opening_status === 'CLOSED'
                ? 'Sedang tutup'
                : 'Hubungi toko untuk jadwal'}
          </p>
        </section>
      )}
    </section>
  );
}

function Content({ supersedes }: { supersedes?: string }) {
  const context = useContext();
  const [reloadRevision, setReloadRevision] = useState(0);
  const [reloading, setReloading] = useState(false);
  const state = useQuery({
    queryKey: ['publication-site', context.identity],
    queryFn: () => apiRequest<State>('/api/v1/publication/site', context),
  });
  return (
    <>
      <AppHeader />
      <PageShell eyebrow="Katalog toko" title="Pengaturan situs">
        <Notice>
          Pratinjau tidak menyimpan perubahan. Penerbitan berlaku setelah seluruh validasi dan hak
          akses terpenuhi.
        </Notice>
        {state.isPending && <p role="status">Memuat pengaturan situs.</p>}
        {state.isError && <Notice kind="error">{errorMessage(state.error)}</Notice>}
        {reloading && <p role="status">Mengambil pengaturan terbaru.</p>}
        {state.data && !state.isError && !reloading && (
          <>
            <p>
              {state.data.data.publication.enabled
                ? 'Situs sedang diterbitkan'
                : 'Situs belum diterbitkan'}
            </p>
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
