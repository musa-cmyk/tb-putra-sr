'use client';
import { useState, useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Field, Notice, PageShell } from '@tbpsr/ui';
import { AppHeader } from '../../../components/app-header';
import { Protected } from '../../../components/protected';
import { useSession } from '../../../providers';
import { ApiError, apiRequest } from '../../../lib/api';

interface Candidate {
  public_slug: string;
  public_name: string | null;
  public_description: string | null;
  seo_title: string | null;
  seo_description: string | null;
  public_sort_order: number;
}
interface State extends Omit<Candidate, 'public_slug'> {
  id: string;
  name: string;
  code: string;
  public_slug: string | null;
  public_enabled: boolean;
  version_no: number;
  ever_published: boolean;
  skus: Array<{
    id: string;
    sku: string;
    active: boolean;
    sales_enabled: boolean;
    public_enabled: boolean;
    version_no: number;
    base_unit_active: boolean;
  }>;
}
interface Preview {
  name: string;
  slug: string;
  description: string | null;
  variants: Array<{ label: string; unit: string }>;
  price: { mode: string };
  preview: true;
}
function useContext() {
  const { accessToken, profile } = useSession();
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
function errorMessage(error: unknown) {
  if (error instanceof ApiError) {
    if (error.code === 'VERSION_CONFLICT')
      return 'Data telah berubah. Muat ulang, bandingkan perubahan, lalu buat pratinjau kembali.';
    if (['FORBIDDEN', 'SCOPE_FORBIDDEN'].includes(error.code))
      return 'Izin atau cakupan akses tidak mengizinkan tindakan ini.';
    if (error.status === 422)
      return 'Isian belum sah. Periksa slug, teks dan SKU sebelum melanjutkan.';
  }
  return 'Tindakan belum berhasil. Muat ulang data untuk memeriksa status terakhir.';
}
function Editor({ state, onReload }: { state: State; onReload: () => Promise<unknown> }) {
  const context = useContext(),
    cache = useQueryClient();
  const [draft, setDraft] = useState<Candidate>({
    public_slug: state.public_slug ?? '',
    public_name: state.public_name,
    public_description: state.public_description,
    seo_title: state.seo_title,
    seo_description: state.seo_description,
    public_sort_order: state.public_sort_order,
  });
  const [preview, setPreview] = useState<Preview | null>(null),
    [notice, setNotice] = useState('');
  const draftRef = useRef(draft);
  const change = (patch: Partial<Candidate>) => {
    const next = { ...draftRef.current, ...patch };
    draftRef.current = next;
    setDraft(next);
    setPreview(null);
    setNotice('');
  };
  const execute = useMutation({
    mutationFn: async (command: {
      kind: 'preview' | 'publish' | 'unpublish' | 'sku';
      sku?: State['skus'][number];
    }) => {
      setNotice('');
      if (command.kind === 'preview') {
        const input = draftRef.current,
          identity = JSON.stringify(input);
        const r = await apiRequest<Preview>(`/api/v1/products/${state.id}/publication/preview`, {
          ...context,
          method: 'POST',
          body: input,
        });
        if (JSON.stringify(draftRef.current) === identity) setPreview(r.data);
        return;
      }
      const s = command.sku;
      const path = s
        ? `/api/v1/skus/${s.id}/publication/${s.public_enabled ? 'unpublish' : 'publish'}`
        : `/api/v1/products/${state.id}/publication/${command.kind}`;
      await apiRequest(path, {
        ...context,
        method: 'POST',
        idempotent: true,
        expectedVersion: s?.version_no ?? state.version_no,
        body: s
          ? {
              ...(!s.public_enabled ? { parent_candidate: draft } : {}),
              expected_version: s.version_no,
            }
          : command.kind === 'publish'
            ? { ...draft, expected_version: state.version_no }
            : { expected_version: state.version_no },
      });
      setPreview(null);
      setNotice('Perubahan tersimpan. Katalog membaca status terbaru tanpa menunggu cache.');
      await cache.invalidateQueries({ queryKey: ['publication-state', context.scope, state.id] });
    },
    onError: () => setPreview(null),
  });
  return (
    <section className="card">
      <h2>{state.name}</h2>
      <p>
        Kode: {state.code} ·{' '}
        {state.public_enabled ? 'Sudah diterbitkan' : 'Belum tampil di katalog'}
      </p>
      <p>Publikasi tidak mengubah harga, jumlah stok, reservasi atau transaksi penjualan.</p>
      <Field
        id="publication-slug"
        label="Alamat produk (slug)"
        value={draft.public_slug}
        disabled={state.public_enabled || state.ever_published}
        onChange={(e) => change({ public_slug: e.target.value })}
      />
      <p>
        Gunakan huruf kecil, angka dan tanda hubung. Alamat yang pernah diterbitkan dipertahankan
        agar tautan pelanggan tetap aman.
      </p>
      <Field
        id="publication-name"
        label="Nama untuk katalog (opsional)"
        value={draft.public_name ?? ''}
        maxLength={200}
        onChange={(e) => change({ public_name: e.target.value || null })}
      />
      <Field
        id="publication-description"
        label="Deskripsi katalog (opsional)"
        value={draft.public_description ?? ''}
        maxLength={10000}
        onChange={(e) => change({ public_description: e.target.value || null })}
      />
      <Field
        id="publication-seo-title"
        label="Judul pencarian (opsional)"
        value={draft.seo_title ?? ''}
        maxLength={160}
        onChange={(e) => change({ seo_title: e.target.value || null })}
      />
      <Field
        id="publication-seo-description"
        label="Ringkasan pencarian (opsional)"
        value={draft.seo_description ?? ''}
        maxLength={320}
        onChange={(e) => change({ seo_description: e.target.value || null })}
      />
      <Field
        id="publication-sort"
        label="Urutan katalog"
        type="number"
        step={1}
        min={-2147483648}
        max={2147483647}
        value={draft.public_sort_order}
        onChange={(e) => change({ public_sort_order: Number(e.target.value) })}
      />
      <h3>Varian yang ditampilkan</h3>
      <ul>
        {state.skus.map((s) => (
          <li key={s.id}>
            {s.sku} — {s.public_enabled ? 'Tampil' : 'Tersembunyi'}{' '}
            {context.can('public.sku.publish') && (
              <Button
                disabled={
                  execute.isPending ||
                  (!s.public_enabled &&
                    (!s.active || !s.sales_enabled || !s.base_unit_active || !draft.public_slug))
                }
                onClick={() => {
                  void execute.mutateAsync({ kind: 'sku', sku: s }).catch(() => {});
                }}
              >
                {s.public_enabled ? 'Sembunyikan varian' : 'Tampilkan varian'}
              </Button>
            )}
          </li>
        ))}
      </ul>
      <p>
        Produk membutuhkan setidaknya satu varian aktif yang diizinkan untuk dijual. Menyembunyikan
        varian terakhir langsung menyembunyikan detail publik.
      </p>
      <div className="page-actions">
        {context.can('public.product.preview') && (
          <Button
            disabled={execute.isPending || !draft.public_slug}
            onClick={() => execute.mutate({ kind: 'preview' })}
          >
            Buat pratinjau
          </Button>
        )}
        {context.can('public.product.publish') && (
          <>
            <Button
              disabled={execute.isPending || !preview}
              onClick={() => execute.mutate({ kind: 'publish' })}
            >
              Terbitkan produk
            </Button>
            <Button
              className="secondary"
              disabled={execute.isPending || !state.public_enabled}
              onClick={() => execute.mutate({ kind: 'unpublish' })}
            >
              Tarik dari katalog
            </Button>
          </>
        )}
        <Button
          className="secondary"
          disabled={execute.isPending}
          onClick={() => {
            setPreview(null);
            void onReload();
          }}
        >
          Muat ulang
        </Button>
      </div>
      {execute.isError && <Notice kind="error">{errorMessage(execute.error)}</Notice>}
      {notice && <Notice kind="success">{notice}</Notice>}
      {preview && (
        <section aria-label="Pratinjau produk">
          <h3>Pratinjau — belum disimpan</h3>
          <h4>{preview.name}</h4>
          <p>{preview.description}</p>
          <p>
            {preview.price.mode === 'HIDDEN'
              ? 'Harga tidak ditampilkan'
              : 'Hubungi toko untuk harga'}{' '}
            · Konfirmasi ke toko
          </p>
          <ul>
            {preview.variants.map((s, i) => (
              <li key={i}>
                {s.label} ({s.unit})
              </li>
            ))}
          </ul>
          <p>Alamat katalog: /produk/{preview.slug}</p>
        </section>
      )}
      <Notice>Belum ada gambar produk yang disetujui untuk katalog.</Notice>
    </section>
  );
}
function Content() {
  const context = useContext(),
    [selected, setSelected] = useState(''),
    [cursor, setCursor] = useState<string | null>(null);
  const products = useQuery({
    queryKey: ['publication-products', context.scope, cursor],
    enabled: context.can('master.product.read'),
    queryFn: () =>
      apiRequest<Array<{ id: string; name: string; code: string }>>(
        '/api/v1/master/products?page_size=100' +
          (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
        context,
      ),
  });
  const state = useQuery({
    queryKey: ['publication-state', context.scope, selected],
    enabled: Boolean(selected),
    queryFn: () => apiRequest<State>(`/api/v1/products/${selected}/publication`, context),
  });
  return (
    <>
      <AppHeader />
      <PageShell eyebrow="Katalog toko" title="Publikasi produk">
        <Notice>
          Pratinjau tidak menyimpan perubahan. Perubahan isian membatalkan pratinjau sebelumnya;
          terbitkan setelah isi sesuai.
        </Notice>
        {!context.can('master.product.read') ? (
          <Notice kind="error">
            Pemilihan produk memerlukan izin baca master produk. Hubungi pengelola akses.
          </Notice>
        ) : (
          <div className="field">
            <label htmlFor="publication-product">Pilih produk</label>
            <select
              id="publication-product"
              value={selected}
              onChange={(e) => setSelected(e.target.value)}
            >
              <option value="">Pilih produk</option>
              {products.data?.data.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code} — {p.name}
                </option>
              ))}
            </select>
            {products.isPending && <p>Memuat produk…</p>}
            {products.isError && <Notice kind="error">{errorMessage(products.error)}</Notice>}
            {products.data?.meta.next_cursor && (
              <Button
                onClick={() => {
                  setSelected('');
                  setCursor(products.data.meta.next_cursor ?? null);
                }}
              >
                Halaman produk berikutnya
              </Button>
            )}
            {cursor && (
              <Button
                className="secondary"
                onClick={() => {
                  setSelected('');
                  setCursor(null);
                }}
              >
                Kembali ke awal
              </Button>
            )}
          </div>
        )}
        {selected && state.isPending && <p>Memuat status publikasi…</p>}
        {state.isError && <Notice kind="error">{errorMessage(state.error)}</Notice>}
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
export function ProductPublicationWorkspace() {
  const context = useContext();
  return (
    <Protected>
      {context.can('public.product.read') ? (
        <Content key={context.scope} />
      ) : (
        <>
          <AppHeader />
          <PageShell eyebrow="Katalog toko" title="Publikasi produk">
            <Notice kind="error">Anda belum memiliki izin membaca publikasi produk.</Notice>
          </PageShell>
        </>
      )}
    </Protected>
  );
}
