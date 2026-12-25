'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import { useCallback, useRef, useState } from 'react';
import { ApiError, apiRequest } from '../lib/api';
import { useLocale } from '../lib/i18n';
import { useSession } from '../providers';
import { inPhotoQueue } from './product-photo-queue';
import { PhotoUnreadableError, shrinkPhoto } from './product-photo-shrink';

// IMG-01 (Owner decision 2026-11-17): one photo per product, kept in the database. The photo is
// fetched with the user's session (never a public link) and cached by its digest, so a replaced
// photo shows up at once while an unchanged one is not downloaded again.

const text = {
  'id-ID': {
    photo: 'Foto produk',
    noPhoto: 'Belum ada foto',
    choose: 'Pilih foto',
    replace: 'Ganti foto',
    remove: 'Hapus foto',
    confirmRemove: 'Hapus foto produk ini?',
    uploading: 'Mengunggah…',
    saved: 'Foto tersimpan.',
    removed: 'Foto dihapus.',
    hint: 'JPEG, PNG atau WebP. Foto otomatis diperkecil sebelum dikirim.',
    unreadable: 'Foto tidak bisa dibaca. Coba foto lain (JPEG atau PNG).',
    conflict: 'Produk baru saja diubah orang lain. Muat ulang halaman lalu coba lagi.',
    forbidden: 'Anda tidak punya izin mengubah foto produk.',
    tooLarge: 'Foto terlalu besar walau sudah diperkecil. Coba foto lain.',
    unknown: 'Hasil belum pasti. Tekan tombol yang sama sekali lagi untuk memastikan.',
    failed: 'Foto belum bisa disimpan. Coba lagi.',
  },
  'en-US': {
    photo: 'Product photo',
    noPhoto: 'No photo yet',
    choose: 'Choose photo',
    replace: 'Replace photo',
    remove: 'Remove photo',
    confirmRemove: 'Remove this product photo?',
    uploading: 'Uploading…',
    saved: 'Photo saved.',
    removed: 'Photo removed.',
    hint: 'JPEG, PNG or WebP. Photos are shrunk before sending.',
    unreadable: 'This photo cannot be read. Try another one (JPEG or PNG).',
    conflict: 'Someone just changed this product. Reload the page and try again.',
    forbidden: 'You are not allowed to change product photos.',
    tooLarge: 'The photo is still too large after shrinking. Try another one.',
    unknown: 'The result is not certain yet. Press the same button again to confirm.',
    failed: 'The photo could not be saved. Try again.',
  },
} as const;
type PhotoKey = keyof (typeof text)['id-ID'];

function usePhotoText() {
  const { locale } = useLocale();
  const catalog = locale === 'id-ID' ? text['id-ID'] : text['en-US'];
  return (key: PhotoKey) => catalog[key];
}

function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('read failed'));
    reader.onerror = () => reject(new Error('read failed'));
    reader.readAsDataURL(blob);
  });
}

/** PHOTO-LAZY-01: true from the moment the element comes near the visible part of the page. */
function useNearScreen() {
  const [near, setNear] = useState(false);
  const watch = useCallback((element: Element | null) => {
    if (!element) return;
    if (typeof IntersectionObserver === 'undefined') {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        setNear(true);
      },
      { rootMargin: '200px' },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [near, watch] as const;
}

/** A busy server or a lost connection is worth another try; a refusal is not. */
const worthRetrying = (error: unknown) =>
  !(error instanceof ApiError) || !error.status || error.status === 429 || error.status >= 500;

export function ProductPhoto({
  productId,
  sha256,
  name,
  size = 'thumb',
}: {
  productId: string;
  sha256: string | null | undefined;
  name: string;
  size?: 'thumb' | 'large';
}) {
  const { accessToken, profile } = useSession();
  const companyId = profile?.session.context.company_id;
  const t = usePhotoText();
  const [near, watch] = useNearScreen();
  const photo = useQuery({
    queryKey: ['product-photo', companyId, productId, sha256],
    enabled: Boolean(near && accessToken && companyId && sha256),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 10 * 60_000,
    retry: (count, error) => count < 2 && worthRetrying(error),
    retryDelay: (count) => 1000 * 2 ** count,
    queryFn: ({ signal }) =>
      inPhotoQueue(async () => {
        const result = await apiRequest<Blob>(`/api/v1/master/products/${productId}/image`, {
          accessToken: accessToken!,
          companyId: companyId!,
          responseType: 'blob',
        });
        return readAsDataUrl(result.data);
      }, signal),
  });
  const className = `product-photo product-photo-${size}`;
  if (sha256 && photo.data)
    // Authenticated bytes as a data URL, so next/image optimisation does not apply.
    return <img className={className} src={photo.data} alt={name} />;
  return (
    <span
      ref={watch}
      className={`${className} product-photo-empty`}
      role="img"
      aria-label={sha256 ? name : `${name}: ${t('noPhoto')}`}
    >
      <span aria-hidden="true">{name.trim().charAt(0).toUpperCase() || '?'}</span>
    </span>
  );
}

interface PhotoProduct {
  id: string;
  name: string;
  version_no: number;
  image_sha256?: string | null;
}

export function ProductPhotoEditor({
  product,
  canEdit,
  onChanged,
}: {
  product: PhotoProduct;
  canEdit: boolean;
  onChanged: () => Promise<void> | void;
}) {
  const { accessToken, profile } = useSession();
  const companyId = profile?.session.context.company_id;
  const t = usePhotoText();
  const input = useRef<HTMLInputElement>(null);
  // One key per intent: a retry after an uncertain result reuses it, a new choice gets a new one.
  const intent = useRef<{ kind: 'set' | 'remove'; key: string; bytes?: ArrayBuffer } | null>(null);
  const [message, setMessage] = useState<{ kind: 'success' | 'error'; text: string }>();

  const command = useMutation({
    mutationFn: async (next: { kind: 'set' | 'remove'; file?: File }) => {
      if (next.file || !intent.current || intent.current.kind !== next.kind) {
        const bytes = next.file ? await shrinkPhoto(next.file) : undefined;
        intent.current = { kind: next.kind, key: crypto.randomUUID(), ...(bytes ? { bytes } : {}) };
      }
      const current = intent.current;
      await apiRequest(`/api/v1/master/products/${product.id}/image`, {
        method: current.kind === 'set' ? 'PUT' : 'DELETE',
        accessToken: accessToken!,
        companyId: companyId!,
        expectedVersion: product.version_no,
        idempotencyKey: current.key,
        ...(current.bytes ? { rawBody: current.bytes } : {}),
      });
      return current.kind;
    },
    onSuccess: async (kind) => {
      intent.current = null;
      setMessage({ kind: 'success', text: t(kind === 'set' ? 'saved' : 'removed') });
      await onChanged();
    },
    onError: (error) => {
      let key: PhotoKey = 'failed';
      if (error instanceof PhotoUnreadableError)
        key = error.message === 'too large' ? 'tooLarge' : 'unreadable';
      else if (error instanceof ApiError) {
        if (error.code === 'VERSION_CONFLICT') key = 'conflict';
        else if (['FORBIDDEN', 'SCOPE_FORBIDDEN'].includes(error.code)) key = 'forbidden';
        else if (error.code === 'VALIDATION_FAILED') key = 'unreadable';
        else if (!error.status || error.status >= 500) key = 'unknown';
      } else key = 'unknown';
      if (key !== 'unknown') intent.current = null;
      setMessage({ kind: 'error', text: t(key) });
    },
  });

  return (
    <div className="product-photo-editor">
      <ProductPhoto
        productId={product.id}
        sha256={product.image_sha256}
        name={product.name}
        size="large"
      />
      {canEdit ? (
        <div className="product-photo-actions">
          <input
            ref={input}
            className="sr-only"
            type="file"
            accept="image/jpeg,image/png,image/webp"
            aria-label={t('choose')}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (file) {
                setMessage(undefined);
                command.mutate({ kind: 'set', file });
              }
            }}
          />
          <button
            type="button"
            disabled={command.isPending}
            onClick={() =>
              intent.current?.kind === 'set' && message?.text === t('unknown')
                ? command.mutate({ kind: 'set' })
                : input.current?.click()
            }
          >
            {command.isPending ? t('uploading') : product.image_sha256 ? t('replace') : t('choose')}
          </button>
          {product.image_sha256 ? (
            <button
              type="button"
              className="secondary"
              disabled={command.isPending}
              onClick={() => {
                if (window.confirm(t('confirmRemove'))) {
                  setMessage(undefined);
                  command.mutate({ kind: 'remove' });
                }
              }}
            >
              {t('remove')}
            </button>
          ) : null}
          <p className="field-hint">{t('hint')}</p>
        </div>
      ) : null}
      {message ? (
        <p role={message.kind === 'error' ? 'alert' : 'status'} className={`photo-${message.kind}`}>
          {message.text}
        </p>
      ) : null}
    </div>
  );
}
