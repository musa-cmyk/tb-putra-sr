// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeliveryPod, type PodDoc } from '../app/delivery/delivery-pod';

// DLV-09: proof of delivery (recipient + server time + 1 photo). Synthetic data only.
const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-pod',
  profile: {
    permissions: ['delivery.complete'],
    user: { id: 'df000000-0000-4000-8000-000000000001' },
    session: {
      id: 'df000000-0000-4000-8000-000000000002',
      context: { company_id: 'df000000-0000-4000-8000-000000000003' },
    },
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));
vi.mock('../app/components/product-photo-shrink', () => ({
  PhotoUnreadableError: class extends Error {},
  shrinkPhoto: vi.fn(async () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2]).buffer),
}));

const lineId = 'df000000-0000-4000-8000-000000000010';
const doc = (changes: Partial<PodDoc> = {}): PodDoc => ({
  id: 'df000000-0000-4000-8000-000000000020',
  status: 'OUT_FOR_DELIVERY',
  version_no: 3,
  recipient_name: 'Pak Mandor',
  items: [
    { id: lineId, line_no: 1, name: 'Semen PC 50 kg', unit: 'Sak', dispatched_qty_base: '3.0000' },
  ],
  proof_of_delivery: null,
  ...changes,
});
const respond = (data: unknown, status = 200) =>
  new Response(JSON.stringify({ data, meta: { request_id: 'x', server_time: 'x' } }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
const show = (d: PodDoc, onDone = vi.fn()) =>
  render(<DeliveryPod doc={d} locale="id-ID" formatDateTime={(iso) => iso} onDone={onDone} />);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('DLV-09 bukti terima', () => {
  it('tanpa foto ditolak di layar; dengan foto: unggah lalu selesaikan dengan jumlah per barang', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) =>
        String(input).endsWith('/pod-photo')
          ? respond({ attachment_id: 'df000000-0000-4000-8000-000000000030' }, 201)
          : respond({ status: 'PARTIAL_DELIVERED' }),
      );
    const onDone = vi.fn();
    show(doc(), onDone);
    expect(screen.getByLabelText('Nama penerima')).toHaveValue('Pak Mandor');
    expect(screen.getByLabelText('Jumlah diterima Semen PC 50 kg')).toHaveValue('3');
    fireEvent.submit(screen.getByRole('form', { name: 'Bukti terima' }));
    expect(await screen.findByText('Ambil foto bukti terima dulu.')).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Foto barang diterima'), {
      target: { files: [new File([new Uint8Array([1])], 'pod.jpg', { type: 'image/jpeg' })] },
    });
    fireEvent.change(screen.getByLabelText('Jumlah diterima Semen PC 50 kg'), {
      target: { value: '2' },
    });
    fireEvent.change(screen.getByLabelText('Nama penerima'), { target: { value: 'Bu Ani' } });
    fireEvent.submit(screen.getByRole('form', { name: 'Bukti terima' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    const [photoUrl, photoInit] = fetch.mock.calls[0]!;
    expect(String(photoUrl)).toContain('/pod-photo');
    expect(new Headers((photoInit as RequestInit).headers).get('content-type')).toBe(
      'application/octet-stream',
    );
    const [doneUrl, doneInit] = fetch.mock.calls[1]!;
    expect(String(doneUrl)).toContain('/complete');
    expect(JSON.parse(String((doneInit as RequestInit).body))).toEqual({
      expected_version: 3,
      recipient_name: 'Bu Ani',
      photo_attachment_id: 'df000000-0000-4000-8000-000000000030',
      items: [{ delivery_order_item_id: lineId, delivered_qty: '2' }],
    });
  });

  it('sudah selesai: menampilkan penerima, jam server, dan status sebagian', () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () => new Response(new Blob([new Uint8Array([1])]), { status: 200 }),
    );
    show(
      doc({
        status: 'PARTIAL_DELIVERED',
        proof_of_delivery: {
          recipient_name: 'Bu Ani',
          received_at: '2026-11-30T05:00:00.000Z',
          notes: null,
          result_status: 'PARTIAL_DELIVERED',
        },
      }),
    );
    expect(screen.getByText('Bu Ani')).toBeInTheDocument();
    expect(screen.getByText('2026-11-30T05:00:00.000Z')).toBeInTheDocument();
    expect(screen.getByText(/Sebagian diterima/u)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('belum berangkat: formulir tidak tampil', () => {
    const { container } = show(doc({ status: 'READY' }));
    expect(container).toBeEmptyDOMElement();
  });
});
