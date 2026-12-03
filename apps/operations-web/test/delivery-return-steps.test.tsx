// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeliveryReturnSteps, type ReturnState } from '../app/delivery/delivery-return-steps';

// DLV-08/10/11: failed trip, goods back to the warehouse (free stock), close. Synthetic data only.
const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-return',
  profile: {
    permissions: ['delivery.attempt.create', 'delivery.return', 'delivery.close'],
    user: { id: 'de000000-0000-4000-8000-000000000001' },
    session: {
      id: 'de000000-0000-4000-8000-000000000002',
      context: { company_id: 'de000000-0000-4000-8000-000000000003' },
    },
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));

const absent = 'de000000-0000-4000-8000-000000000010';
const refused = 'de000000-0000-4000-8000-000000000011';
const doc = (changes: Partial<ReturnState> = {}): ReturnState => ({
  id: 'de000000-0000-4000-8000-000000000020',
  status: 'OUT_FOR_DELIVERY',
  version_no: 3,
  items: [
    {
      line_no: 1,
      name: 'Semen PC 50 kg',
      unit: 'Sak',
      dispatched_qty_base: '3.0000',
      delivered_qty_base: '0.0000',
      returned_qty_base: '0.0000',
    },
  ],
  failure: null,
  returned_at: null,
  closed_at: null,
  fail_reasons: [
    { id: absent, name: 'Penerima tidak ada di lokasi', requires_note: false },
    { id: refused, name: 'Barang ditolak pelanggan', requires_note: true },
  ],
  ...changes,
});
const respond = (data: unknown) =>
  new Response(JSON.stringify({ data, meta: { request_id: 'x', server_time: 'x' } }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
const show = (d: ReturnState, onDone = vi.fn()) =>
  render(
    <DeliveryReturnSteps doc={d} locale="id-ID" formatDateTime={(iso) => iso} onDone={onDone} />,
  );

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('DLV-08/10/11 kirim gagal, kembali ke gudang, tutup', () => {
  it('kirim gagal: alasan wajib, catatan wajib bila alasannya meminta, lalu dikirim', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => respond({}));
    const onDone = vi.fn();
    show(doc(), onDone);
    fireEvent.click(screen.getByRole('button', { name: 'Catat kirim gagal' }));
    expect(screen.getByLabelText('Alasan')).toBeRequired();
    fireEvent.change(screen.getByLabelText('Alasan'), { target: { value: refused } });
    expect(screen.getByLabelText('Catatan')).toBeRequired();
    fireEvent.change(screen.getByLabelText('Catatan'), { target: { value: ' Semen basah ' } });
    fireEvent.submit(screen.getByRole('form', { name: 'Catat kirim gagal' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toContain('/attempts');
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({
      expected_version: 3,
      outcome: 'FAILED',
      reason_code_id: refused,
      note: 'Semen basah',
    });
  });

  it('gagal: menampilkan alasan dan sisa barang, lalu diterima kembali di gudang', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => respond({}));
    const onDone = vi.fn();
    show(
      doc({
        status: 'FAILED',
        version_no: 4,
        failure: {
          reason: 'Barang ditolak pelanggan',
          note: 'Semen basah',
          failed_at: '2026-11-30T05:00:00.000Z',
        },
      }),
      onDone,
    );
    expect(screen.getByText(/Barang ditolak pelanggan \(Semen basah\)/u)).toBeInTheDocument();
    expect(screen.getByText('Semen PC 50 kg: 3 Sak')).toBeInTheDocument();
    expect(screen.getByText(/bisa dijual lagi/u)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Tutup surat jalan' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Terima kembali di gudang' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toContain('/return-to-warehouse');
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({ expected_version: 4 });
  });

  it('terkirim sebagian: hanya sisa yang belum diterima yang kembali', () => {
    show(
      doc({
        status: 'PARTIAL_DELIVERED',
        items: [
          {
            line_no: 1,
            name: 'Semen PC 50 kg',
            unit: 'Sak',
            dispatched_qty_base: '3.0000',
            delivered_qty_base: '2.0000',
            returned_qty_base: '0.0000',
          },
          {
            line_no: 2,
            name: 'Pasir',
            unit: 'm3',
            dispatched_qty_base: '1.5000',
            delivered_qty_base: '1.5000',
            returned_qty_base: '0.0000',
          },
        ],
      }),
    );
    expect(screen.getByText('Semen PC 50 kg: 1 Sak')).toBeInTheDocument();
    expect(screen.queryByText(/Pasir/u)).not.toBeInTheDocument();
  });

  it('sudah kembali: bisa ditutup; sudah ditutup: tidak ada tombol', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => respond({}));
    const onDone = vi.fn();
    const { unmount } = show(
      doc({ status: 'RETURNED', version_no: 5, returned_at: '2026-11-30T06:00:00.000Z' }),
      onDone,
    );
    expect(screen.getByText(/sudah kembali ke gudang/u)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Tutup surat jalan' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(String(fetch.mock.calls[0]![0])).toContain('/close');
    unmount();
    show(doc({ status: 'CLOSED', version_no: 6, closed_at: '2026-11-30T07:00:00.000Z' }));
    expect(screen.getByText(/Surat jalan ditutup/u)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('belum berangkat: tidak tampil', () => {
    const { container } = show(doc({ status: 'READY' }));
    expect(container).toBeEmptyDOMElement();
  });
});
