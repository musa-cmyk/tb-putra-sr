// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import type { components } from '@tbpsr/api-client';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageSwitch, LocaleProvider } from '../app/lib/i18n';
import { ProductPublicationWorkspace } from '../app/admin/publication/products/publication-workspace';
import { BranchPublicationWorkspace } from '../app/admin/publication/branches/publication-workspace';
import { SitePublicationWorkspace } from '../app/admin/publication/site/publication-workspace';
import { whatsappNumber } from '../app/admin/publication/whatsapp-number';
import { bindAuthenticatedApiSession } from './helpers/api-session';

const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-publication-token',
  profile: {
    user: { id: '7a000000-0000-4000-8000-000000000001' },
    session: {
      id: '7a000000-0000-4000-8000-000000000002',
      version_no: 1,
      context: { company_id: '7a000000-0000-4000-8000-000000000003' },
    },
    permissions: [
      'master.product.read',
      'public.product.read',
      'public.product.preview',
      'public.product.publish',
      'public.sku.publish',
      'public.branch.read',
      'public.branch.preview',
      'public.branch.publish',
      'public.site.read',
      'public.site.preview',
      'public.site.publish',
      'approval.request.read',
    ],
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock('../app/components/app-header', () => ({ AppHeader: () => <LanguageSwitch /> }));
let client: QueryClient;
let binding: ReturnType<typeof bindAuthenticatedApiSession>;
const allPermissions = [...session.profile.permissions];
const productId = '7a000000-0000-4000-8000-000000000010';
const branchId = '7a000000-0000-4000-8000-000000000011';
const receiptId = '7a000000-0000-4000-8000-000000000012';
const supersedesId = '7a000000-0000-4000-8000-000000000013';
const productState = {
  id: productId,
  code: 'PUB-1',
  name: 'Nama produk pengguna',
  public_slug: 'draft-product',
  public_name: 'Nama katalog pengguna',
  public_description: 'Isi deskripsi pengguna',
  seo_title: 'SEO pengguna',
  seo_description: null,
  public_sort_order: 7,
  public_enabled: false,
  version_no: 3,
  ever_published: false,
  skus: [
    {
      id: '7a000000-0000-4000-8000-000000000014',
      sku: 'SKU-PUB-1',
      active: true,
      sales_enabled: true,
      public_enabled: true,
      version_no: 4,
      base_unit_active: true,
    },
  ],
};
const hours = {
  timezone: 'Asia/Jakarta',
  weekly: {
    MONDAY: [{ open: '09:00', close: '17:00' }],
    TUESDAY: [],
    WEDNESDAY: [],
    THURSDAY: [],
    FRIDAY: [],
    SATURDAY: [],
    SUNDAY: [],
  },
  holiday_overrides: [
    {
      date: '2027-01-01',
      closed: false,
      label: 'Libur pengguna',
      intervals: [{ open: '11:00', close: '12:00' }],
    },
  ],
};
const branchState = {
  id: branchId,
  code: 'BR-PUB',
  name: 'Cabang pengguna',
  phone: null,
  address_json: { street: 'Jalan sintetis' },
  public_whatsapp: '6280000000000',
  public_map_url: null,
  business_hours_json: hours,
  public_enabled: false,
  version_no: 5,
};
type SiteState = components['schemas']['SitePublicationRead'];
const siteValues = {
  'public_site.publication': { enabled: true },
  'public_site.profile': {
    name: 'Nama situs pengguna',
    tagline: 'Tagline pengguna',
    about: 'Tentang pengguna',
    seo_title: 'Judul pengguna',
  },
  'public_site.hero': { title: 'Hero pengguna', body: 'Teks pengguna', cta_target: '/produk' },
  'public_site.contact': {
    phone: '0800000000',
    email: 'demo@example.invalid',
    whatsapp: '6280000000000',
  },
  'public_site.price_policy': { mode: 'CONTACT_FOR_PRICE', price_list_id: null, branch_ids: [] },
  'public_site.availability_policy': { mode: 'CONTACT_STORE' },
  'public_site.featured_policy': { mode: 'MANUAL', product_ids: [] },
  'public_site.promotion': {},
  'public_site.analytics': { enabled: false },
};
const siteState: SiteState = {
  settings: Object.entries(siteValues).map(([key, value]) => ({
    key: key as SiteState['settings'][number]['key'],
    value,
    valid: true,
    version_no: key === 'public_site.publication' ? 3 : 2,
    effective_from: '2026-11-01T00:00:00.000Z',
    effective_to: null,
    locked: false,
  })),
  hostname_summary: [],
  publication: {
    enabled: true,
    configured: true,
    published_at: '2026-10-01T00:00:00.000Z',
    version_no: 3,
  },
};
type ListState = components['schemas']['ProductPublicationList'];
const listOf = (items: ListState['items']): ListState => ({
  items,
  counts: {
    shown: items.filter((row) => row.public_enabled).length,
    hidden: items.filter((row) => !row.public_enabled && row.showable).length,
    unavailable: items.filter((row) => !row.public_enabled && !row.showable).length,
  },
  next_after: null,
  public_url: 'https://katalog.invalid',
});
const listRow = (id: string, name: string, more: Partial<ListState['items'][number]> = {}) => ({
  id,
  code: 'PUB-1',
  name,
  category_name: 'Cat',
  brand_name: null,
  public_enabled: false,
  showable: true,
  has_photo: true,
  ...more,
});
let listState = listOf([]);
let bulkReplies: Array<components['schemas']['ProductPublicationBulkResult']>;
let requests: Request[];
let failPublish: boolean;
let emptyChoices: boolean;
let previewError: { code: string; status: number } | null;
function json(data: unknown) {
  return new Response(
    JSON.stringify({
      data,
      meta: { next_cursor: null, request_id: '7a000000-0000-4000-8000-000000000099' },
    }),
    { headers: { 'content-type': 'application/json' } },
  );
}
async function read(request: Request): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (request.method === 'GET') {
    if (path === '/api/v1/publication/products') return json(emptyChoices ? listOf([]) : listState);
    if (path.endsWith('/me/contexts'))
      return json({
        branches: emptyChoices
          ? []
          : [{ id: branchId, code: branchState.code, name: branchState.name }],
      });
    if (path === `/api/v1/products/${productId}/publication`) return json(productState);
    if (path === `/api/v1/branches/${branchId}/publication`) return json(branchState);
    if (path === '/api/v1/publication/site') return json(siteState);
  } else {
    if (path.endsWith('/preview') && previewError)
      return new Response(
        JSON.stringify({
          error: { code: previewError.code, message: 'SYNTHETIC_PRIVATE_PUBLICATION_DETAIL' },
          meta: { request_id: '7a000000-0000-4000-8000-000000000099' },
        }),
        { status: previewError.status, headers: { 'content-type': 'application/json' } },
      );
    if (path === `/api/v1/products/${productId}/publication/publish` && failPublish) {
      failPublish = false;
      throw new TypeError('Synthetic uncertain result');
    }
    const body = (await request.clone().json()) as Record<string, unknown>;
    if (path === `/api/v1/products/${productId}/publication/preview`)
      return json({
        name: body.public_name,
        slug: body.public_slug,
        description: body.public_description,
        variants: [{ label: 'Varian pengguna', unit: 'PCS' }],
        price: { mode: 'HIDDEN' },
        preview: true,
      });
    if (path === `/api/v1/branches/${branchId}/publication/preview`)
      return json({
        name: branchState.name,
        code: branchState.code,
        address: branchState.address_json,
        phone: null,
        whatsapp: body.public_whatsapp,
        map_url: body.public_map_url,
        map_point: String(body.public_map_url).includes('query=')
          ? { latitude: -7.5, longitude: 110.7 }
          : null,
        business_hours: body.business_hours_json,
        opening_status: 'OPEN',
        preview: true,
      });
    if (path === '/api/v1/publication/products/bulk') return json(bulkReplies.shift());
    if (path === '/api/v1/publication/site/preview') {
      const candidate = (await request
        .clone()
        .json()) as components['schemas']['SitePublicationCandidate'];
      return json({
        name: candidate.profile.name,
        tagline: candidate.profile.tagline,
        about: candidate.profile.about,
        canonical_url: 'https://example.invalid',
        logo_url: null,
        seo: { title: candidate.profile.seo_title, description: candidate.profile.seo_description },
        hero: candidate.hero,
        navigation: [],
        contact: candidate.contact,
        opening_status: 'CLOSED',
        promotion: null,
        analytics: null,
        preview: true,
      });
    }
    if (path === '/api/v1/publication/site/requests')
      return json({ id: receiptId, document_no: 'PUB-SYNTH-001', status: 'PENDING' });
    if (path.endsWith('/publish') || path.endsWith('/unpublish'))
      return json({ version_no: 4, enabled: true });
  }
  throw new Error(`Unmocked publication fixture ${request.method} ${path}`);
}
function mount(Component: typeof ProductPublicationWorkspace, supersedes?: string) {
  return render(
    <QueryClientProvider client={client}>
      <LocaleProvider>
        {supersedes ? <SitePublicationWorkspace supersedes={supersedes} /> : <Component />}
      </LocaleProvider>
    </QueryClientProvider>,
  );
}
function command(path: string) {
  return requests.filter(
    (request) => request.method === 'POST' && new URL(request.url).pathname === path,
  );
}
beforeEach(() => {
  localStorage.clear();
  session.profile.permissions = [...allPermissions];
  requests = [];
  bulkReplies = [];
  listState = listOf([listRow(productId, productState.name)]);
  failPublish = false;
  emptyChoices = false;
  previewError = null;
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  binding = bindAuthenticatedApiSession(session);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const request =
      input instanceof Request
        ? input
        : new Request(new URL(String(input), 'http://localhost'), init);
    requests.push(request);
    return read(request);
  });
});
afterEach(() => {
  cleanup();
  client.clear();
  binding.dispose();
  vi.restoreAllMocks();
});

const workspaces = [
  { name: 'products', Component: ProductPublicationWorkspace, title: 'Product publication' },
  { name: 'branches', Component: BranchPublicationWorkspace, title: 'Branch publication' },
  { name: 'site', Component: SitePublicationWorkspace, title: 'Site settings' },
] as const;
describe('PRD-ADM-008 / AC-GEN-035 / PUB-FR-012 publication localization', () => {
  it.each(workspaces)(
    'repro: changes publication UI to English: $name',
    async ({ Component, title }) => {
      const user = userEvent.setup();
      render(
        <QueryClientProvider client={client}>
          <LocaleProvider>
            <Component />
          </LocaleProvider>
        </QueryClientProvider>,
      );
      await user.selectOptions(screen.getByRole('combobox', { name: 'Bahasa' }), 'en-US');
      expect(screen.getByRole('heading', { level: 1, name: title })).toBeVisible();
    },
  );

  it('keeps product draft/preview/content and retry intent unchanged across language changes', async () => {
    const user = userEvent.setup();
    mount(ProductPublicationWorkspace);
    await user.click(await screen.findByRole('button', { name: 'Atur Nama produk pengguna' }));
    const name = await screen.findByLabelText('Nama untuk katalog (opsional)');
    await user.clear(name);
    await user.type(name, 'Nama publik pengguna');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Bahasa' }), 'en-US');
    expect(screen.getByLabelText('Catalog name (optional)')).toHaveValue('Nama publik pengguna');
    await user.click(screen.getByRole('button', { name: 'Create preview' }));
    expect(await screen.findByRole('region', { name: 'Product preview' })).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Nama publik pengguna' })).toBeVisible();
    failPublish = true;
    await user.click(screen.getByRole('button', { name: 'Publish product' }));
    await screen.findByText(
      'The action did not succeed. Reload the data to check the latest state.',
    );
    const first = command(`/api/v1/products/${productId}/publication/publish`)[0]!;
    await user.click(screen.getByRole('button', { name: 'Create preview' }));
    await screen.findByRole('region', { name: 'Product preview' });
    await user.click(screen.getByRole('button', { name: 'Publish product' }));
    await screen.findByText(
      'Changes saved. The catalog reads the latest state without waiting for the cache.',
    );
    const second = command(`/api/v1/products/${productId}/publication/publish`)[1]!;
    expect(second.headers.get('Idempotency-Key')).toBe(first.headers.get('Idempotency-Key'));
    expect(second.headers.get('If-Match')).toBe('"v3"');
    await expect(second.clone().json()).resolves.toEqual(await first.clone().json());
    await expect(second.clone().json()).resolves.toMatchObject({
      public_name: 'Nama publik pengguna',
      public_slug: 'draft-product',
      public_sort_order: 7,
      expected_version: 3,
    });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Language' }), 'id-ID');
    expect(
      screen.getByText('Perubahan tersimpan. Katalog membaca status terbaru tanpa menunggu cache.'),
    ).toBeVisible();
  });

  it('translates dynamic branch day/holiday labels while preserving schedule values and candidate body', async () => {
    const user = userEvent.setup();
    mount(BranchPublicationWorkspace);
    await screen.findByRole('option', {
      name: (_name, element) => element.getAttribute('value') === branchId,
    });
    await user.selectOptions(await screen.findByLabelText('Pilih cabang'), branchId);
    await screen.findByLabelText('Buka Senin 1');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Bahasa' }), 'en-US');
    expect(screen.getByRole('group', { name: 'Monday' })).toBeVisible();
    expect(screen.getByLabelText('Open Monday 1')).toHaveValue('09:00');
    expect(screen.getByLabelText('Close Monday 1')).toHaveValue('17:00');
    expect(screen.getByLabelText('Exception label 1')).toHaveValue('Libur pengguna');
    expect(screen.getByLabelText('Open exception 1, range 1')).toHaveValue('11:00');
    expect(screen.getByLabelText('Exception date 1')).toHaveValue('2027-01-01');
    await user.click(screen.getByRole('button', { name: 'Branch preview' }));
    await screen.findByRole('region', { name: 'Branch preview' });
    expect(screen.getByText('Open now')).toBeVisible();
    await expect(
      command(`/api/v1/branches/${branchId}/publication/preview`)[0]!.clone().json(),
    ).resolves.toEqual({
      public_whatsapp: branchState.public_whatsapp,
      public_map_url: null,
      business_hours_json: hours,
    });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Language' }), 'id-ID');
    expect(screen.getByLabelText('Buka Senin 1')).toHaveValue('09:00');
    expect(screen.getByRole('region', { name: 'Pratinjau cabang' })).toBeVisible();
  });

  it('PUB-MAP-01: alamat dikirim lengkap setelah diubah, dan pratinjau memberi tahu soal gambar peta', async () => {
    const user = userEvent.setup();
    mount(BranchPublicationWorkspace);
    await screen.findByRole('option', {
      name: (_name, element) => element.getAttribute('value') === branchId,
    });
    await user.selectOptions(await screen.findByLabelText('Pilih cabang'), branchId);
    await user.type(await screen.findByLabelText('Jalan dan dusun'), 'Jalan Uji 1');
    await user.type(screen.getByLabelText('Kecamatan'), 'Uji');
    const map = screen.getByLabelText('Tautan lokasi Maps (opsional)');
    await user.type(map, 'https://maps.app.goo.gl/Contoh123');
    await user.click(screen.getByRole('button', { name: 'Pratinjau cabang' }));
    expect(await screen.findByText(/^Gambar peta tidak tampil/)).toBeVisible();
    await user.clear(map);
    await user.type(map, 'https://www.google.com/maps/search/?api=1&query=-7.5,110.7');
    await user.click(screen.getByRole('button', { name: 'Pratinjau cabang' }));
    expect(await screen.findByText('Gambar peta akan tampil di katalog.')).toBeVisible();
    await expect(
      command(`/api/v1/branches/${branchId}/publication/preview`).at(-1)!.clone().json(),
    ).resolves.toMatchObject({
      public_map_url: 'https://www.google.com/maps/search/?api=1&query=-7.5,110.7',
      address: {
        line1: 'Jalan Uji 1',
        village: null,
        district: 'Uji',
        city: null,
        province: null,
        postal_code: null,
      },
    });
  });

  it('keeps site candidate/enums/preview and approval receipt/version metadata through locale changes', async () => {
    const user = userEvent.setup();
    mount(SitePublicationWorkspace, supersedesId);
    const name = await screen.findByLabelText('Nama situs');
    await user.clear(name);
    await user.type(name, 'Toko pengguna');
    await user.selectOptions(screen.getByLabelText('Informasi harga'), 'HIDDEN');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Bahasa' }), 'en-US');
    expect(screen.getByLabelText('Site name')).toHaveValue('Toko pengguna');
    expect(screen.getByLabelText('Price information')).toHaveValue('HIDDEN');
    expect(
      screen.getByRole('option', { name: 'Numeric prices - configuration is not ready' }),
    ).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Site preview' }));
    await screen.findByRole('region', { name: 'Site preview' });
    expect(screen.getByText('Currently closed')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Request publication' }));
    await screen.findByRole('link', { name: 'Review request' });
    const request = command('/api/v1/publication/site/requests')[0]!;
    expect(request.headers.get('Idempotency-Key')).toBeTruthy();
    expect(request.headers.get('If-Match')).toBe('"v3"');
    await expect(request.clone().json()).resolves.toMatchObject({
      action: 'PUBLISH',
      expected_version: 3,
      expected_setting_versions: { 'public_site.publication': 3, 'public_site.profile': 2 },
      supersedes_approval_request_id: supersedesId,
      candidate: {
        profile: { name: 'Toko pengguna' },
        price_policy: { mode: 'HIDDEN' },
        availability_policy: { mode: 'CONTACT_STORE' },
        analytics: { enabled: false },
      },
    });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Language' }), 'id-ID');
    expect(screen.getByLabelText('Nama situs')).toHaveValue('Toko pengguna');
    expect(screen.getByRole('link', { name: 'Tinjau pengajuan' })).toHaveAttribute(
      'href',
      `/approvals/${receiptId}`,
    );
    expect(
      screen.getByText(/Pengajuan PUB-SYNTH-001 diterima dan menunggu pemeriksaan/),
    ).toBeVisible();
  });

  it('PUB-EASY-01 accepts a WhatsApp number the way people write it', () => {
    expect(whatsappNumber('0812-0000 0000')).toBe('6281200000000');
    expect(whatsappNumber('+62 812 0000 0000')).toBe('6281200000000');
    expect(whatsappNumber('  ')).toBeNull();
  });

  it('PUB-EASY-01 shows everything in steps and names what was skipped', async () => {
    const user = userEvent.setup();
    const skipped = { id: branchId, name: 'Barang lama', reason: 'NO_SELLABLE_SKU' as const };
    bulkReplies = [
      { changed: 25, skipped: [], remaining: 5 },
      { changed: 5, skipped: [skipped], remaining: 0 },
    ];
    mount(ProductPublicationWorkspace);
    expect(await screen.findByRole('link', { name: 'Buka katalog' })).toHaveAttribute(
      'href',
      'https://katalog.invalid',
    );
    await user.click(screen.getByRole('button', { name: 'Tampilkan semua' }));
    expect(await screen.findByText(/^30 barang sekarang tampil/u)).toBeVisible();
    expect(screen.getByText(/tidak aktif: Barang lama/u)).toBeVisible();
    const sent = command('/api/v1/publication/products/bulk');
    expect(sent).toHaveLength(2);
    for (const request of sent) {
      await expect(request.clone().json()).resolves.toEqual({ action: 'PUBLISH' });
      expect(request.headers.get('Idempotency-Key')).toBeTruthy();
    }
    expect(sent[0]!.headers.get('Idempotency-Key')).not.toBe(
      sent[1]!.headers.get('Idempotency-Key'),
    );
  });

  it('PUB-EASY-01 changes only the ticked products and never one that cannot be shown', async () => {
    const user = userEvent.setup();
    listState = listOf([
      listRow(productId, 'Paku'),
      listRow(branchId, 'Semen', { public_enabled: true }),
      listRow(receiptId, 'Rusak', { showable: false }),
    ]);
    bulkReplies = [{ changed: 1, skipped: [], remaining: 0 }];
    mount(ProductPublicationWorkspace);
    expect(await screen.findByRole('checkbox', { name: 'Pilih Rusak' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Tampilkan yang dipilih (0)' })).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: 'Pilih semua di halaman ini' }));
    expect(screen.getByRole('button', { name: 'Tampilkan yang dipilih (1)' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Sembunyikan yang dipilih (1)' }));
    expect(await screen.findByText(/^1 barang disembunyikan/u)).toBeVisible();
    await expect(command('/api/v1/publication/products/bulk')[0]!.clone().json()).resolves.toEqual({
      action: 'UNPUBLISH',
      product_ids: [branchId],
    });
  });

  it.each(workspaces)(
    'localizes denied read access without querying protected data: $name',
    async ({ Component, name }) => {
      session.profile.permissions = [];
      localStorage.setItem('tbpsr-locale', 'en-US');
      mount(Component);
      const message =
        name === 'products'
          ? 'You do not have permission to read product publication.'
          : name === 'branches'
            ? 'You do not have permission to read branch publication.'
            : 'You do not have permission to open this page.';
      expect(await screen.findByText(message)).toBeVisible();
      expect(requests).toHaveLength(0);
    },
  );

  it.each([
    {
      Component: ProductPublicationWorkspace,
      label: 'Atur Nama produk pengguna',
      id: productId,
      button: 'Create preview',
      code: 'VERSION_CONFLICT',
      status: 409,
      message: 'Data changed. Reload, compare the changes, then create a new preview.',
    },
    {
      Component: BranchPublicationWorkspace,
      label: 'Pilih cabang',
      id: branchId,
      button: 'Branch preview',
      code: 'VALIDATION_FAILED',
      status: 422,
      message: 'Invalid input. Review the number, link, time zone and opening hours.',
    },
    {
      Component: SitePublicationWorkspace,
      label: '',
      id: '',
      button: 'Site preview',
      code: 'STATE_CONFLICT',
      status: 409,
      message: 'Configuration or state does not allow this action. Reload and review.',
    },
  ])(
    'renders localized public guidance instead of raw server text: $button',
    async ({ Component, label, id, button, code, status, message }) => {
      const user = userEvent.setup();
      mount(Component);
      if (Component === ProductPublicationWorkspace)
        await user.click(await screen.findByRole('button', { name: label }));
      else if (label) {
        const select = await screen.findByLabelText(label);
        await screen.findByRole('option', {
          name: (_name, element) => element.getAttribute('value') === id,
        });
        await user.selectOptions(select, id);
      } else await screen.findByLabelText('Nama situs');
      previewError = { code, status };
      await user.selectOptions(screen.getByRole('combobox', { name: 'Bahasa' }), 'en-US');
      await user.click(await screen.findByRole('button', { name: button }));
      await screen.findByText(new RegExp(message.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
      expect(document.body.textContent).not.toContain('SYNTHETIC_PRIVATE_PUBLICATION_DETAIL');
    },
  );

  it.each([
    {
      Component: ProductPublicationWorkspace,
      path: '/api/v1/publication/products',
      loading: 'Loading products.',
      data: listOf([]),
    },
    {
      Component: BranchPublicationWorkspace,
      path: '/api/v1/me/contexts',
      loading: 'Loading branches.',
      data: { branches: [] },
    },
    {
      Component: SitePublicationWorkspace,
      path: '/api/v1/publication/site',
      loading: 'Loading site settings.',
      data: siteState,
    },
  ])(
    'uses the current locale while an initial read is pending: $loading',
    async ({ Component, path, loading, data }) => {
      let finish!: (response: Response) => void;
      vi.mocked(fetch).mockImplementation(async (input, init) => {
        const request =
          input instanceof Request
            ? input
            : new Request(new URL(String(input), 'http://localhost'), init);
        requests.push(request);
        return new URL(request.url).pathname === path
          ? new Promise<Response>((resolve) => {
              finish = resolve;
            })
          : read(request);
      });
      const user = userEvent.setup();
      mount(Component);
      await user.selectOptions(screen.getByRole('combobox', { name: 'Bahasa' }), 'en-US');
      expect(screen.getByText(loading)).toBeVisible();
      await act(async () => finish(json(data)));
      await waitFor(() => expect(screen.queryByText(loading)).not.toBeInTheDocument());
    },
  );

  it.each([{ Component: BranchPublicationWorkspace, label: 'Choose a branch' }])(
    'localizes the existing empty selection without fabricating content: $label',
    async ({ Component, label }) => {
      emptyChoices = true;
      localStorage.setItem('tbpsr-locale', 'en-US');
      mount(Component);
      const select = await screen.findByRole('combobox', { name: label });
      expect(select.querySelectorAll('option')).toHaveLength(1);
      expect(select).toHaveValue('');
      expect(screen.queryByLabelText('Catalog name (optional)')).not.toBeInTheDocument();
      expect(screen.queryByLabelText('Visitor WhatsApp (optional)')).not.toBeInTheDocument();
      expect(requests.every((request) => request.method === 'GET')).toBe(true);
    },
  );
});
