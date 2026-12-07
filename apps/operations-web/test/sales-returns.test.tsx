// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SalesReturns, type Eligibility } from '../app/sales/returns/sales-returns';

// RET-01/02/03: request a return from the invoice; every return waits for the Pemeriksa.
const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-return',
  profile: {
    permissions: [
      'return.sales.create',
      'return.sales.read',
      'return.sales.receive',
      'return.sales.settle',
    ],
    user: { id: 'dd000000-0000-4000-8000-000000000001' },
    session: {
      id: 'dd000000-0000-4000-8000-000000000002',
      context: { company_id: 'dd000000-0000-4000-8000-000000000003' },
    },
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));

const semen = 'dd000000-0000-4000-8000-000000000010';
const cat = 'dd000000-0000-4000-8000-000000000011';
const wrongBuy = 'dd000000-0000-4000-8000-000000000020';
const broken = 'dd000000-0000-4000-8000-000000000021';
const eligibility: Eligibility = {
  invoice: {
    id: 'dd000000-0000-4000-8000-000000000030',
    document_no: 'INV/PST/202612/0007',
    invoice_date: '2026-12-01',
    customer_name: 'Pak Budi',
    fulfillment_type: 'PICKUP',
  },
  problem: null,
  today: '2026-12-03',
  lines: [
    {
      sales_invoice_item_id: semen,
      line_no: 1,
      description: 'Semen PC 50 kg',
      unit: 'Sak',
      invoice_qty: '7.0000',
      received_qty: '7.0000',
      returned_qty: '0',
      returnable_qty: '7.0000',
      line_total: '455000.00',
      last_day: '2026-12-08',
      blocked_reason: null,
    },
    {
      sales_invoice_item_id: cat,
      line_no: 2,
      description: 'Cat tinting 5 kg',
      unit: 'Kaleng',
      invoice_qty: '1.0000',
      received_qty: '1.0000',
      returned_qty: '0',
      returnable_qty: '0.0000',
      line_total: '250000.00',
      last_day: '2026-12-08',
      blocked_reason: 'Produk ini tidak bisa diretur.',
    },
  ],
  reasons: [
    { id: broken, name: 'Barang cacat', requires_note: true },
    { id: wrongBuy, name: 'Salah beli', requires_note: false },
  ],
};
const respond = (data: unknown, status = 200) =>
  new Response(JSON.stringify({ data, meta: { request_id: 'x', server_time: 'x' } }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {children}
  </QueryClientProvider>
);
const show = () =>
  render(<SalesReturns locale="id-ID" formatDateTime={(iso) => iso} />, { wrapper });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('RET-01/02 retur penjualan', () => {
  it('cari faktur, barang yang tidak bisa diretur menyebut alasannya, ajukan dengan alasan per barang', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/eligibility')) return respond(eligibility);
      if (init?.method === 'POST') return respond({ document_no: 'RTJ/PST/202612/0001' }, 201);
      return respond({ items: [] });
    });
    show();
    fireEvent.change(screen.getByLabelText('Nomor faktur'), {
      target: { value: ' INV/PST/202612/0007 ' },
    });
    fireEvent.submit(screen.getByRole('form', { name: 'Cari faktur' }));
    expect(await screen.findByText(/Faktur INV\/PST\/202612\/0007/u)).toBeInTheDocument();
    const lookup = fetch.mock.calls.find(([u]) => String(u).includes('/eligibility'))!;
    expect(String(lookup[0])).toContain('invoice_no=INV%2FPST%2F202612%2F0007');
    expect(screen.getByText('Produk ini tidak bisa diretur.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Jumlah retur Cat tinting 5 kg')).not.toBeInTheDocument();
    // Nothing entered: refused on the screen.
    fireEvent.submit(screen.getByRole('form', { name: 'Ajukan retur' }));
    expect(
      await screen.findByText('Isi jumlah retur pada minimal satu barang.'),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Jumlah retur Semen PC 50 kg'), {
      target: { value: '2' },
    });
    fireEvent.change(screen.getByLabelText('Alasan retur Semen PC 50 kg'), {
      target: { value: broken },
    });
    // A reason that needs a note makes the note required.
    expect(screen.getByLabelText('Catatan')).toBeRequired();
    fireEvent.change(screen.getByLabelText('Catatan'), { target: { value: ' Sak sobek ' } });
    fireEvent.submit(screen.getByRole('form', { name: 'Ajukan retur' }));
    expect(
      await screen.findByText(
        'Retur RTJ/PST/202612/0001 diajukan dan menunggu persetujuan Pemeriksa.',
      ),
    ).toBeInTheDocument();
    const post = fetch.mock.calls.find(([, i]) => i?.method === 'POST')!;
    expect(JSON.parse(String((post[1] as RequestInit).body))).toEqual({
      sales_invoice_id: eligibility.invoice.id,
      notes: 'Sak sobek',
      items: [{ sales_invoice_item_id: semen, qty: '2', reason_code_id: broken }],
    });
    expect(new Headers((post[1] as RequestInit).headers).get('idempotency-key')).toBeTruthy();
  });

  it('PICKUP-01 retur dijemput: pilih zona jemput, ikut diajukan untuk diputuskan Pemeriksa', async () => {
    const zone = 'dd000000-0000-4000-8000-000000000077';
    session.profile.permissions.push('master.delivery_zone.read');
    try {
      const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input);
        if (url.includes('/eligibility')) return respond(eligibility);
        if (url.includes('/delivery-zones'))
          return respond([{ id: zone, name: 'Zona 2', fee: '50000.00' }]);
        if (init?.method === 'POST') return respond({ document_no: 'RTJ/PST/202612/0009' }, 201);
        return respond({ items: [] });
      });
      show();
      fireEvent.change(screen.getByLabelText('Nomor faktur'), {
        target: { value: 'INV/PST/202612/0007' },
      });
      fireEvent.submit(screen.getByRole('form', { name: 'Cari faktur' }));
      fireEvent.change(await screen.findByLabelText('Jumlah retur Semen PC 50 kg'), {
        target: { value: '2' },
      });
      fireEvent.change(screen.getByLabelText('Alasan retur Semen PC 50 kg'), {
        target: { value: broken },
      });
      fireEvent.change(screen.getByLabelText('Catatan'), { target: { value: 'Sak sobek' } });
      const handover = await screen.findByLabelText(/Penyerahan barang/u);
      fireEvent.change(handover, { target: { value: zone } });
      expect(screen.getByText(/Retur dijemput diputuskan Pemeriksa/u)).toBeInTheDocument();
      fireEvent.submit(screen.getByRole('form', { name: 'Ajukan retur' }));
      expect(await screen.findByText(/RTJ\/PST\/202612\/0009 diajukan/u)).toBeInTheDocument();
      const post = fetch.mock.calls.find(([, i]) => i?.method === 'POST')!;
      expect(JSON.parse(String((post[1] as RequestInit).body))).toMatchObject({
        pickup_zone_id: zone,
      });
    } finally {
      session.profile.permissions.pop();
    }
  });

  it('daftar retur menampilkan status dengan bahasa sehari-hari', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      respond({
        items: [
          {
            id: 'dd000000-0000-4000-8000-000000000040',
            document_no: 'RTJ/PST/202612/0002',
            status: 'REJECTED',
            invoice_no: 'INV/PST/202612/0007',
            customer_name: 'Pak Budi',
            return_value: '130000.00',
            requested_at: '2026-12-03T02:00:00.000Z',
          },
        ],
      }),
    );
    show();
    expect(await screen.findByText('RTJ/PST/202612/0002')).toBeInTheDocument();
    expect(screen.getByText('Ditolak')).toBeInTheDocument();
    expect(screen.getByText('Rp 130.000')).toBeInTheDocument();
  });

  it('faktur dibatalkan: alasannya tampil dan tombol ajukan tidak aktif', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
      String(input).includes('/eligibility')
        ? respond({
            ...eligibility,
            problem: 'Faktur ini sudah dibatalkan; retur tidak bisa dibuat.',
          })
        : respond({ items: [] }),
    );
    show();
    fireEvent.change(screen.getByLabelText('Nomor faktur'), { target: { value: 'INV-1' } });
    fireEvent.submit(screen.getByRole('form', { name: 'Cari faktur' }));
    expect(
      await screen.findByText('Faktur ini sudah dibatalkan; retur tidak bisa dibuat.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ajukan retur' })).toBeDisabled();
  });

  it('RET-04/05 terima barang: pilah layak jual dan rusak, jumlah lebih ditolak di layar', async () => {
    const returnId = 'dd000000-0000-4000-8000-000000000050';
    const itemId = 'dd000000-0000-4000-8000-000000000051';
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (init?.method === 'POST')
        return respond({ document_no: 'RTJ/PST/202612/0003', status: 'RECEIVING' });
      if (url.endsWith(`/sales-returns/${returnId}`))
        return respond({
          id: returnId,
          document_no: 'RTJ/PST/202612/0003',
          status: 'APPROVED',
          version_no: 2,
          invoice_no: 'INV/PST/202612/0007',
          customer_name: 'Pak Budi',
          items: [
            {
              id: itemId,
              line_no: 1,
              description: 'Semen PC 50 kg',
              unit: 'Sak',
              qty: '3.0000',
              received_qty: '0.0000',
              condition_code: 'PENDING',
            },
          ],
        });
      return respond({
        items: [
          {
            id: returnId,
            document_no: 'RTJ/PST/202612/0003',
            status: 'APPROVED',
            invoice_no: 'INV/PST/202612/0007',
            customer_name: 'Pak Budi',
            return_value: '195000.00',
            requested_at: '2026-12-03T02:00:00.000Z',
          },
        ],
      });
    });
    show();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Terima barang RTJ/PST/202612/0003' }),
    );
    const good = await screen.findByLabelText('Layak jual Semen PC 50 kg');
    fireEvent.change(good, { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('Rusak Semen PC 50 kg'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Simpan penerimaan' }));
    expect(
      await screen.findByText('Semen PC 50 kg: paling banyak 3 Sak lagi.'),
    ).toBeInTheDocument();
    // RET-07: fewer than returned is refused on the screen.
    fireEvent.change(good, { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Simpan penerimaan' }));
    expect(
      await screen.findByText(
        /Pelanggan harus membawa semua barang retur\. Semen PC 50 kg: perlu 3 Sak, tercatat 2 Sak/u,
      ),
    ).toBeInTheDocument();
    fireEvent.change(good, { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Simpan penerimaan' }));
    expect(
      await screen.findByText('Barang retur RTJ/PST/202612/0003 diterima.'),
    ).toBeInTheDocument();
    const post = fetch.mock.calls.find(([, i]) => i?.method === 'POST')!;
    expect(String(post[0])).toContain(`/sales-returns/${returnId}/receive`);
    expect(JSON.parse(String(post[1]!.body))).toEqual({
      expected_version: 2,
      items: [
        { sales_return_item_id: itemId, condition: 'SELLABLE', qty: '2' },
        { sales_return_item_id: itemId, condition: 'DAMAGED', qty: '1' },
      ],
    });
  });

  it('RET-06 selesaikan: potong utang dulu, sisanya uang tunai dari laci; masalah mematikan tombol', async () => {
    const returnId = 'dd000000-0000-4000-8000-000000000060';
    const list = {
      items: [
        {
          id: returnId,
          document_no: 'RTJ/PST/202612/0004',
          status: 'RECEIVED',
          invoice_no: 'INV/PST/202612/0009',
          customer_name: 'Pak Budi',
          return_value: '30000.00',
          requested_at: '2026-12-03T02:00:00.000Z',
        },
      ],
    };
    const preview = {
      id: returnId,
      document_no: 'RTJ/PST/202612/0004',
      status: 'RECEIVED',
      version_no: 4,
      invoice_no: 'INV/PST/202612/0009',
      return_value: '30000.00',
      invoice_owed: '10000.00',
      offset_amount: '10000.00',
      refund_amount: '20000.00',
      drawer: { id: 'dd000000-0000-4000-8000-000000000061', document_no: 'KAS-7' },
      problem: null as string | null,
    };
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (init?.method === 'POST')
        return respond({ document_no: 'RTJ/PST/202612/0004', status: 'SETTLED' });
      if (url.endsWith('/settlement')) return respond(preview);
      return respond(list);
    });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Selesaikan RTJ/PST/202612/0004' }));
    expect(
      await screen.findByText('Serahkan Rp 20.000 tunai kepada pelanggan setelah menyimpan.'),
    ).toBeInTheDocument();
    expect(screen.getByText('KAS-7')).toBeInTheDocument();
    expect(screen.getAllByText('Rp 10.000', { selector: 'dd' })).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Selesaikan retur' }));
    expect(await screen.findByText('Retur RTJ/PST/202612/0004 selesai.')).toBeInTheDocument();
    const post = fetch.mock.calls.find(([, i]) => i?.method === 'POST')!;
    expect(String(post[0])).toContain(`/sales-returns/${returnId}/settle`);
    expect(JSON.parse(String(post[1]!.body))).toEqual({ expected_version: 4 });
    expect(new Headers(post[1]!.headers).get('idempotency-key')).toBeTruthy();
  });

  it('RET-06 laci belum dibuka: alasannya tampil dan tombol selesaikan tidak aktif', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
      String(input).endsWith('/settlement')
        ? respond({
            id: 'dd000000-0000-4000-8000-000000000070',
            document_no: 'RTJ/PST/202612/0005',
            status: 'RECEIVED',
            version_no: 4,
            invoice_no: 'INV/PST/202612/0010',
            return_value: '10000.00',
            invoice_owed: '0.00',
            offset_amount: '0.00',
            refund_amount: '10000.00',
            drawer: null,
            problem: 'Buka laci kas Anda di cabang ini untuk mengembalikan uang pelanggan.',
          })
        : respond({
            items: [
              {
                id: 'dd000000-0000-4000-8000-000000000070',
                document_no: 'RTJ/PST/202612/0005',
                status: 'RECEIVED',
                invoice_no: 'INV/PST/202612/0010',
                customer_name: null,
                return_value: '10000.00',
                requested_at: '2026-12-03T02:00:00.000Z',
              },
            ],
          }),
    );
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Selesaikan RTJ/PST/202612/0005' }));
    expect(
      await screen.findByText(
        'Buka laci kas Anda di cabang ini untuk mengembalikan uang pelanggan.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Selesaikan retur' })).toBeDisabled();
  });

  it('RET-07 retur disetujui yang barangnya tidak dibawa: dibatalkan dengan alasan', async () => {
    const returnId = 'dd000000-0000-4000-8000-000000000080';
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (init?.method === 'POST')
        return respond({
          id: returnId,
          document_no: 'RTJ/PST/202612/0006',
          status: 'CANCELLED',
          version_no: 3,
        });
      if (url.endsWith(`/sales-returns/${returnId}`))
        return respond({ id: returnId, document_no: 'RTJ/PST/202612/0006', version_no: 2 });
      return respond({
        items: [
          {
            id: returnId,
            document_no: 'RTJ/PST/202612/0006',
            status: 'APPROVED',
            invoice_no: 'INV/PST/202612/0011',
            customer_name: 'Pak Budi',
            return_value: '10000.00',
            requested_at: '2026-12-04T02:00:00.000Z',
          },
        ],
      });
    });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Batalkan RTJ/PST/202612/0006' }));
    const submit = await screen.findByRole('button', { name: 'Batalkan retur' });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Alasan pembatalan'), {
      target: { value: ' Barang tidak dibawa ' },
    });
    fireEvent.click(submit);
    expect(await screen.findByText('Retur RTJ/PST/202612/0006 dibatalkan.')).toBeInTheDocument();
    const post = fetch.mock.calls.find(([, i]) => i?.method === 'POST')!;
    expect(String(post[0])).toContain(`/sales-returns/${returnId}/cancel`);
    expect(JSON.parse(String(post[1]!.body))).toEqual({
      expected_version: 2,
      note: 'Barang tidak dibawa',
    });
  });

  const transferReturn = 'dd000000-0000-4000-8000-000000000090';
  const transferList = {
    items: [
      {
        id: transferReturn,
        document_no: 'RTJ/PST/202612/0007',
        status: 'RECEIVED',
        invoice_no: 'INV/PST/202612/0012',
        customer_name: 'Bu Transfer',
        return_value: '10000.00',
        requested_at: '2026-12-04T02:00:00.000Z',
      },
    ],
  };
  const transferPreview = (transfer: Record<string, unknown> | null, canPay = false) => ({
    id: transferReturn,
    document_no: 'RTJ/PST/202612/0007',
    status: 'RECEIVED',
    version_no: 3,
    invoice_no: 'INV/PST/202612/0012',
    return_value: '10000.00',
    invoice_owed: '0.00',
    offset_amount: '0.00',
    refund_amount: '10000.00',
    drawer: null,
    refund_route: 'TRANSFER',
    transfer,
    can_pay_transfer: canPay,
    problem: 'Faktur ini dibayar transfer/QRIS; uangnya dikembalikan lewat transfer balik.',
  });

  it('RFD-01 faktur dibayar transfer: kasir mengajukan transfer balik, bukan uang dari laci', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (init?.method === 'POST')
        return respond({ document_no: 'RTJ/PST/202612/0007', status: 'REQUESTED' }, 201);
      if (url.endsWith('/settlement')) return respond(transferPreview(null));
      return respond(transferList);
    });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Selesaikan RTJ/PST/202612/0007' }));
    expect(await screen.findByText(/tidak diambil dari laci/u)).toBeInTheDocument();
    expect(screen.getByText('Dikembalikan lewat transfer balik')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Selesaikan retur' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Ajukan transfer balik' }));
    expect(
      await screen.findByText(
        'Transfer balik retur RTJ/PST/202612/0007 diajukan; menunggu Pemeriksa.',
      ),
    ).toBeInTheDocument();
    const post = fetch.mock.calls.find(([, i]) => i?.method === 'POST')!;
    expect(String(post[0])).toContain(`/sales-returns/${transferReturn}/refund-transfer-request`);
    expect(JSON.parse(String(post[1]!.body))).toEqual({ expected_version: 3 });
  });

  it('DEP-04 uang retur boleh disimpan sebagai deposit pelanggan, tanpa laci dan tanpa transfer', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (init?.method === 'POST')
        return respond({ document_no: 'RTJ/PST/202612/0007', status: 'SETTLED' });
      if (url.endsWith('/settlement'))
        return respond({ ...transferPreview(null), deposit_problem: null });
      return respond(transferList);
    });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Selesaikan RTJ/PST/202612/0007' }));
    expect(await screen.findByText(/disimpan sebagai deposit pelanggan/u)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Simpan sebagai deposit' }));
    expect(
      await screen.findByText(
        'Retur RTJ/PST/202612/0007 selesai; uangnya masuk deposit pelanggan.',
      ),
    ).toBeInTheDocument();
    const post = fetch.mock.calls.find(([, i]) => i?.method === 'POST')!;
    expect(String(post[0])).toContain(`/sales-returns/${transferReturn}/settle`);
    expect(JSON.parse(String(post[1]!.body))).toEqual({
      expected_version: 3,
      refund_to: 'DEPOSIT',
    });
  });

  it('FEE-01 biaya restocking tampil sebelum retur diselesaikan', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
      String(input).endsWith('/settlement')
        ? respond({
            ...transferPreview(null),
            restocking_fee: '4.00',
            restock_sellable_pct: '10.00',
            restock_damaged_pct: '20.00',
            deposit_problem: null,
          })
        : respond(transferList),
    );
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Selesaikan RTJ/PST/202612/0007' }));
    expect(
      await screen.findByText('Biaya restocking (layak jual 10%, rusak 20%) - ditahan toko'),
    ).toBeInTheDocument();
    expect(screen.getByText(/^- Rp/u)).toBeInTheDocument();
  });

  it('DEP-04 sudah ada pengajuan transfer balik: pilihan deposit tidak muncul', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
      String(input).endsWith('/settlement')
        ? respond({
            ...transferPreview({
              id: 'aa000000-0000-4000-8000-000000000099',
              status: 'REQUESTED',
              approval_status: 'PENDING',
              approval_no: 'APR-1',
            }),
            deposit_problem: 'Retur ini sudah punya pengajuan transfer balik.',
          })
        : respond(transferList),
    );
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Selesaikan RTJ/PST/202612/0007' }));
    expect(await screen.findByText(/Menunggu persetujuan Pemeriksa/u)).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Simpan sebagai deposit' }),
    ).not.toBeInTheDocument();
  });

  it('RFD-01 menunggu Pemeriksa: tidak ada tombol; disetujui: Pemilik/Keuangan mencatat rekening dan referensi', async () => {
    const before = [...session.profile.permissions];
    session.profile.permissions = ['return.sales.read', 'return.sales.refund_transfer'];
    try {
      let current: Record<string, unknown> = transferPreview(
        {
          id: 'dd000000-0000-4000-8000-000000000091',
          status: 'REQUESTED',
          approval_status: 'PENDING',
          approval_no: 'APR-9',
        },
        true,
      );
      const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input);
        if (init?.method === 'POST')
          return respond({ document_no: 'RTJ/PST/202612/0007', status: 'SETTLED' });
        if (url.includes('/api/v1/banks'))
          return respond([
            { id: 'dd000000-0000-4000-8000-000000000095', name: 'BCA Toko', active: true },
          ]);
        if (url.endsWith('/refund-transfer')) return respond(current);
        return respond(transferList);
      });
      const view = show();
      fireEvent.click(
        await screen.findByRole('button', { name: 'Selesaikan RTJ/PST/202612/0007' }),
      );
      expect(
        await screen.findByText('Menunggu persetujuan Pemeriksa (APR-9).'),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Catat transfer balik' }),
      ).not.toBeInTheDocument();
      view.unmount();
      current = transferPreview(
        {
          id: 'dd000000-0000-4000-8000-000000000091',
          status: 'APPROVED',
          approval_status: 'APPROVED',
          approval_no: 'APR-9',
        },
        true,
      );
      show();
      fireEvent.click(
        await screen.findByRole('button', { name: 'Selesaikan RTJ/PST/202612/0007' }),
      );
      const pay = await screen.findByRole('button', { name: 'Catat transfer balik' });
      expect(pay).toBeDisabled();
      await screen.findByRole('option', { name: 'BCA Toko' });
      fireEvent.change(screen.getByLabelText('Dari rekening toko'), {
        target: { value: 'dd000000-0000-4000-8000-000000000095' },
      });
      fireEvent.change(screen.getByLabelText('Nomor referensi transfer'), {
        target: { value: ' BALIK 01 ' },
      });
      fireEvent.click(pay);
      expect(
        await screen.findByText('Transfer balik dicatat; retur RTJ/PST/202612/0007 selesai.'),
      ).toBeInTheDocument();
      const post = fetch.mock.calls.find(([, i]) => i?.method === 'POST')!;
      expect(String(post[0])).toContain(`/sales-returns/${transferReturn}/refund-transfer`);
      expect(JSON.parse(String(post[1]!.body))).toEqual({
        expected_version: 3,
        bank_id: 'dd000000-0000-4000-8000-000000000095',
        reference_no: 'BALIK 01',
      });
    } finally {
      session.profile.permissions = before;
    }
  });
});
