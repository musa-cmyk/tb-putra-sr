// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeliveryDispatchSteps, type DispatchState } from '../app/delivery/delivery-dispatch-steps';

// DLV-05/06/07: assign driver, mark ready, dispatch. Synthetic data only.
const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-dispatch',
  profile: {
    permissions: ['delivery.assign', 'delivery.prepare', 'delivery.dispatch'],
    user: { id: 'de000000-0000-4000-8000-000000000001' },
    session: {
      id: 'de000000-0000-4000-8000-000000000002',
      context: { company_id: 'de000000-0000-4000-8000-000000000003' },
    },
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));

const driverId = 'de000000-0000-4000-8000-000000000010';
const state = (changes: Partial<DispatchState> = {}): DispatchState => ({
  id: 'de000000-0000-4000-8000-000000000020',
  status: 'WAITING',
  version_no: 1,
  assignment: null,
  dispatched_at: null,
  drivers: [{ id: driverId, name: 'Pak Sopir' }],
  ...changes,
});
const ok = () =>
  new Response(JSON.stringify({ data: {}, meta: { request_id: 'x', server_time: 'x' } }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
const show = (doc: DispatchState, onDone = vi.fn()) =>
  render(
    <DeliveryDispatchSteps
      doc={doc}
      locale="id-ID"
      formatDateTime={(iso) => iso}
      onDone={onDone}
    />,
  );

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('DLV-05/06/07 langkah pengiriman', () => {
  it('menunggu: sopir dipilih lalu ditugaskan; siap dimuat tersedia; belum bisa berangkat', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ok());
    const onDone = vi.fn();
    show(state(), onDone);
    expect(screen.getByText('Belum ada sopir.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tandai siap dimuat' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Berangkatkan' })).not.toBeInTheDocument();
    const assign = screen.getByRole('button', { name: 'Tugaskan sopir' });
    expect(assign).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Pilih sopir'), { target: { value: driverId } });
    fireEvent.change(screen.getByLabelText('Nomor kendaraan (boleh kosong)'), {
      target: { value: ' AD 1234 XY ' },
    });
    fireEvent.click(assign);
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toContain('/assign');
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({
      expected_version: 1,
      driver_employee_id: driverId,
      vehicle_reference: 'AD 1234 XY',
    });
  });

  it('siap tanpa sopir: tombol berangkat terkunci dengan penjelasan; dengan sopir bisa berangkat', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ok());
    show(state({ status: 'READY', version_no: 2 }));
    expect(screen.getByText('Tugaskan sopir dulu sebelum berangkat.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Berangkatkan' })).toBeDisabled();
    cleanup();
    const onDone = vi.fn();
    show(
      state({
        status: 'READY',
        version_no: 3,
        assignment: {
          driver_employee_id: driverId,
          driver_name: 'Pak Sopir',
          vehicle_reference: null,
        },
      }),
      onDone,
    );
    expect(screen.getByRole('definition')).toHaveTextContent('Pak Sopir');
    fireEvent.click(screen.getByRole('button', { name: 'Berangkatkan' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toContain('/dispatch');
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({ expected_version: 3 });
    expect(new Headers((init as RequestInit).headers).get('idempotency-key')).toBeTruthy();
  });

  it('sudah berangkat: hanya keterangan, tanpa tombol; batal: tidak tampil', () => {
    show(
      state({
        status: 'OUT_FOR_DELIVERY',
        version_no: 4,
        drivers: [],
        dispatched_at: '2026-11-30T03:00:00.000Z',
        assignment: {
          driver_employee_id: driverId,
          driver_name: 'Pak Sopir',
          vehicle_reference: 'AD 1234 XY',
        },
      }),
    );
    expect(screen.getByText('Berangkat 2026-11-30T03:00:00.000Z.')).toBeInTheDocument();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    cleanup();
    const { container } = show(state({ status: 'CANCELLED' }));
    expect(container).toBeEmptyDOMElement();
  });
});
