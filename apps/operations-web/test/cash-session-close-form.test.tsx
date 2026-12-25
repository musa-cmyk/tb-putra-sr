import type * as ApiModule from '../app/lib/api';
// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CashSessionCloseForm,
  cashDifference,
  type CashCloseSession,
} from '../app/cash/sessions/cash-session-close-form';
import { CancelDraftPanel } from '../app/payments/receipts/cancel-draft-panel';
import { ApiError } from '../app/lib/api';
import { LocaleProvider } from '../app/lib/i18n';

const state = vi.hoisted(() => ({
  session: {
    accessToken: 'token',
    profile: {
      user: { id: 'u-cashier' },
      permissions: ['cash.session.close', 'payment.receipt.cancel'],
      session: { context: { company_id: 'c-1', counter_id: 'k-1' } },
    },
  },
  request: vi.fn(),
}));
vi.mock('../app/providers', () => ({ useSession: () => state.session }));
vi.mock('../app/lib/api', async (original) => ({
  ...(await original<typeof ApiModule>()),
  apiRequest: state.request,
}));

const session = (changes: Partial<CashCloseSession> = {}): CashCloseSession => ({
  id: 's-1',
  document_no: 'KAS-1',
  status: 'OPEN',
  version_no: 3,
  cashier_id: 'u-cashier',
  counter_id: 'k-1',
  expected_amount_cache: '150000.00',
  ...changes,
});
const reasons = [
  { id: 'r-1', name: 'Salah hitung', requires_note: false },
  { id: 'r-2', name: 'Lainnya', requires_note: true },
];
const mount = (node: React.ReactNode) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <LocaleProvider>{node}</LocaleProvider>
    </QueryClientProvider>,
  );
const route = (handlers: Record<string, () => unknown>) =>
  state.request.mockImplementation((path: string) => {
    for (const [key, handler] of Object.entries(handlers))
      if (path.endsWith(key)) return Promise.resolve(handler());
    return Promise.reject(new Error('unexpected ' + path));
  });
afterEach(() => {
  cleanup();
  state.request.mockReset();
  state.session.profile.user.id = 'u-cashier';
});

describe('cashDifference', () => {
  it('subtracts exactly in cents', () => {
    expect(cashDifference('149000.00', '150000.00')).toBe('-1000.00');
    expect(cashDifference('150000.50', '150000.00')).toBe('0.50');
    expect(cashDifference('9007199254740993.00', '9007199254740992.99')).toBe('0.01');
  });
});

describe('CashSessionCloseForm (CMD-13)', () => {
  it('closes a balanced drawer without a reason', async () => {
    route({
      'closing-reasons': () => ({ data: reasons }),
      '/close': () => ({ data: { id: 's-1', status: 'CLOSED', version_no: 5 } }),
    });
    const done = vi.fn();
    mount(<CashSessionCloseForm session={session()} onDone={done} />);
    fireEvent.change(screen.getByLabelText('Uang fisik dihitung (Rp)'), {
      target: { value: '150000' },
    });
    expect(screen.getByText('Tidak ada selisih.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Tutup kas' }));
    await waitFor(() => expect(done).toHaveBeenCalled());
    const call = state.request.mock.calls.find(([p]) => String(p).endsWith('/close'))!;
    expect(call[0]).toBe('/api/v1/cash-sessions/s-1/close');
    expect(call[1]).toMatchObject({
      method: 'POST',
      body: { expected_version: 3, counted_amount: '150000.00' },
    });
    expect(call[1].body).not.toHaveProperty('reason_code_id');
  });

  it('requires a reason (and a note when the reason says so) for any difference', async () => {
    route({ 'closing-reasons': () => ({ data: reasons }) });
    mount(<CashSessionCloseForm session={session()} onDone={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Uang fisik dihitung (Rp)'), {
      target: { value: '149000' },
    });
    expect(screen.getByText(/^Selisih:/)).toHaveTextContent('Selisih: Rp -1.000');
    const submit = screen.getByRole('button', { name: 'Ajukan tutup kas dengan selisih' });
    expect(submit).toBeDisabled();
    await screen.findByRole('option', { name: 'Lainnya' });
    fireEvent.change(screen.getByLabelText('Alasan selisih'), { target: { value: 'r-2' } });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Catatan (wajib)'), { target: { value: 'Uang robek' } });
    expect(submit).toBeEnabled();
  });

  it('lists unposted draft receipts and keeps the same key on retry', async () => {
    let attempts = 0;
    state.request.mockImplementation((path: string) => {
      if (path.endsWith('closing-reasons')) return Promise.resolve({ data: reasons });
      attempts += 1;
      return attempts === 1
        ? Promise.reject(
            new ApiError(
              'STATE_CONFLICT',
              'Masih ada struk tunai yang belum dibukukan.',
              undefined,
              409,
              [{ field: 'payment_receipts', code: 'UNPOSTED_RECEIPT', message: 'KW-0001' }],
            ),
          )
        : Promise.reject(new TypeError('network'));
    });
    mount(<CashSessionCloseForm session={session()} onDone={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Uang fisik dihitung (Rp)'), {
      target: { value: '150000' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Tutup kas' }));
    expect(await screen.findByText('KW-0001')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Tutup kas' }));
    await screen.findByText(/Hasil tutup kas belum diketahui/);
    const keys = state.request.mock.calls
      .filter(([p]) => String(p).endsWith('/close'))
      .map(([, o]) => (o as { idempotencyKey: string }).idempotencyKey);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it('is hidden for another cashier, another counter or a closed drawer', () => {
    state.request.mockResolvedValue({ data: reasons });
    const { container, rerender } = mount(
      <CashSessionCloseForm session={session({ cashier_id: 'u-other' })} onDone={vi.fn()} />,
    );
    expect(container).toBeEmptyDOMElement();
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <CashSessionCloseForm session={session({ counter_id: 'k-2' })} onDone={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(container).toBeEmptyDOMElement();
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <CashSessionCloseForm session={session({ status: 'CLOSED' })} onDone={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe('CancelDraftPanel (SIP-06c)', () => {
  const receipt = { id: 'p-1', status: 'DRAFT', version_no: 2, counter_id: 'k-1' };
  it('cancels a draft with a chosen reason', async () => {
    route({
      'cancel-reasons': () => ({
        data: [{ id: 'x-1', name: 'Salah input', requires_note: false }],
      }),
      '/cancel': () => ({ data: { id: 'p-1', status: 'FAILED', version_no: 3 } }),
    });
    const done = vi.fn();
    mount(<CancelDraftPanel receipt={receipt} onCancelled={done} />);
    fireEvent.click(screen.getByRole('button', { name: 'Batalkan konsep struk' }));
    await screen.findByRole('option', { name: 'Salah input' });
    fireEvent.change(screen.getByLabelText('Alasan pembatalan'), { target: { value: 'x-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ya, batalkan konsep' }));
    await waitFor(() => expect(done).toHaveBeenCalled());
    const call = state.request.mock.calls.find(([p]) => String(p).endsWith('/cancel'))!;
    expect(call[0]).toBe('/api/v1/payment-receipts/p-1/cancel');
    expect(call[1]).toMatchObject({ body: { expected_version: 2, reason_code_id: 'x-1' } });
  });
  it('is not offered for a posted receipt', () => {
    const { container } = mount(
      <CancelDraftPanel receipt={{ ...receipt, status: 'POSTED' }} onCancelled={vi.fn()} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
