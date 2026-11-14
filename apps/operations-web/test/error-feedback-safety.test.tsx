import type { ReactNode } from 'react';
// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocaleProvider, useLocale } from '../app/lib/i18n';
import { ApiError } from '../app/lib/api';
import { MasterApiError } from '../app/master/master-api';
import { masterErrorMessage } from '../app/master/master-errors';
import { useMasterText } from '../app/master/master-i18n';
import { PricingWorkspace } from '../app/master/pricing/pricing-workspace';
import { limitError, LimitErrorSummary } from '../app/master/pricing/manual-limits/limit-feedback';
import { useLimitMessages } from '../app/master/pricing/manual-limits/limit-i18n';
import { withErrorTrace } from '../app/lib/error-feedback';

const marker = 'SYNTHETIC_PRIVATE_DETAIL_NOT_FOR_UI';
const requestId = '78000000-0000-4000-8000-000000000001';
const state = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-feedback-read-token',
  profile: {
    permissions: ['master.price_list.read'],
    session: {
      id: '78000000-0000-4000-8000-000000000002',
      version_no: 1,
      context: { company_id: '78000000-0000-4000-8000-000000000003' },
    },
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => state }));
vi.mock('../app/components/protected', () => ({
  Protected: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('../app/components/app-header', () => ({ AppHeader: () => null }));
let client: QueryClient;
beforeEach(() => {
  localStorage.clear();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.spyOn(globalThis, 'fetch').mockImplementation(
    async () =>
      new Response(
        JSON.stringify({
          error: {
            code: 'INTERNAL_ERROR',
            message: marker,
            field_errors: [{ field: 'internal.context', code: 'INVALID', message: marker }],
          },
          meta: { request_id: requestId },
        }),
        { status: 500, headers: { 'content-type': 'application/json' } },
      ),
  );
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
});

describe('AC-GEN-002 / AC-GEN-035 / AC-GEN-036 safe error feedback', () => {
  it('withholds arbitrary Master details and retains canonical error code/request ID', () => {
    const { result } = renderHook(() => useMasterText(), { wrapper: LocaleProvider });
    const text = masterErrorMessage(
      new MasterApiError('INTERNAL_ERROR', marker, requestId),
      result.current('unavailable'),
      result.current,
    );
    expect(text).not.toContain(marker);
    expect(text).toContain('INTERNAL_ERROR');
    expect(text).toContain(requestId);
  });

  it('withholds top-level and field details for manual limits while retaining safe field links', () => {
    const { result } = renderHook(() => useLimitMessages(), { wrapper: LocaleProvider });
    const error = new ApiError('VALIDATION_FAILED', marker, requestId, 422, [
      { field: 'allowance_amount', code: 'INVALID', message: marker },
      { field: 'internal.context', message: marker },
    ]);
    const feedback = limitError(error, result.current);
    render(<LimitErrorSummary error={feedback} />);
    expect(screen.queryByText(new RegExp(marker))).not.toBeInTheDocument();
    expect(feedback.text).toContain('VALIDATION_FAILED');
    expect(feedback.text).toContain(requestId);
    expect(feedback.fields).toEqual([{ id: 'limit-amount', label: result.current.amount }]);
  });

  it('withholds raw Pricing top-level/field details and shows tracing for the same failure', async () => {
    render(
      <LocaleProvider>
        <QueryClientProvider client={client}>
          <PricingWorkspace />
        </QueryClientProvider>
      </LocaleProvider>,
    );
    await screen.findAllByText(/Data tidak tersedia|SYNTHETIC_PRIVATE_DETAIL_NOT_FOR_UI/);
    expect(document.body.textContent).not.toContain(marker);
    expect(document.body.textContent).not.toContain('internal.context');
    expect(document.body.textContent).toContain('INTERNAL_ERROR');
    expect(document.body.textContent).toContain(requestId);
  });

  it.each(['id-ID', 'en-US'] as const)(
    'preserves public Master guidance without echoing details: %s',
    (locale) => {
      const { result } = renderHook(() => ({ masterText: useMasterText(), ...useLocale() }), {
        wrapper: LocaleProvider,
      });
      act(() => result.current.setLocale(locale));
      const t = result.current.masterText;
      const cases = [
        ['VERSION_CONFLICT', marker, 'conflict'],
        ['STATE_CONFLICT', 'No effective approval policy applies', 'missingApprovalPolicy'],
        ['STATE_CONFLICT', 'SKU-unit proposal effective time has passed', 'proposalTimePassed'],
        ['STATE_CONFLICT', marker, 'stateConflict'],
        ['FORBIDDEN', marker, 'forbidden'],
        ['SCOPE_FORBIDDEN', marker, 'forbidden'],
        ['AUTH_SESSION_CHANGED', marker, 'sessionExpired'],
        ['VALIDATION_FAILED', marker, 'validation'],
        ['DUPLICATE_BUSINESS_KEY', marker, 'duplicateKey'],
        ['BARCODE_ALREADY_CLAIMED', marker, 'barcodePermanent'],
      ] as const;
      for (const [code, message, key] of cases) {
        const error = Object.freeze(new MasterApiError(code, message, requestId));
        const feedback = masterErrorMessage(error, t('unavailable'), t);
        expect(feedback).toContain(t(key));
        expect(feedback).toContain(`[${code}]`);
        expect(feedback).toContain(requestId);
        expect(feedback).not.toContain(marker);
        expect(error.message).toBe(message);
        expect(error.code).toBe(code);
        expect(error.requestId).toBe(requestId);
      }
    },
  );

  it('keeps unknown/not-found Master failures visible through safe fallback and original diagnostics', () => {
    const t = (key: string) => key;
    for (const code of ['NEW_FAILURE_CODE', 'RESOURCE_NOT_FOUND', 'INTERNAL_ERROR']) {
      const error = Object.freeze(new MasterApiError(code, marker, requestId));
      expect(masterErrorMessage(error, 'SAFE_FALLBACK', t)).toBe(
        `SAFE_FALLBACK [${code}] request_id=${requestId}`,
      );
      expect(error.message).toBe(marker);
    }
    expect(masterErrorMessage(new Error(marker), 'SAFE_FALLBACK', t)).toBe('SAFE_FALLBACK');
  });

  it.each(['id-ID', 'en-US'] as const)(
    'uses localized limit guidance for auth/conflict/validation/unexpected errors: %s',
    (locale) => {
      const { result } = renderHook(() => ({ m: useLimitMessages(), ...useLocale() }), {
        wrapper: LocaleProvider,
      });
      act(() => result.current.setLocale(locale));
      const m = result.current.m;
      const cases = [
        ['AUTHENTICATION_REQUIRED', 401, m.sessionExpired],
        ['FORBIDDEN', 403, m.forbidden],
        ['VERSION_CONFLICT', 409, m.conflict],
        ['STATE_CONFLICT', 409, m.conflict],
        ['VALIDATION_FAILED', 422, m.validation],
        ['INTERNAL_ERROR', 500, m.unavailable],
      ] as const;
      for (const [code, status, guidance] of cases) {
        const error = Object.freeze(new ApiError(code, marker, requestId, status));
        const feedback = limitError(error, m);
        expect(feedback.text).toContain(guidance);
        expect(feedback.text).toContain(`[${code}] HTTP ${status} request_id=${requestId}`);
        expect(feedback.text).not.toContain(marker);
        expect(error).toMatchObject({ code, status, message: marker, requestId });
      }
      expect(limitError(new TypeError(marker), m)).toEqual({ text: m.offline });
      expect(limitError(new Error(marker), m)).toEqual({ text: m.unavailable });
    },
  );

  it('allowlists and deduplicates limit field links without accepting prototype or arbitrary field names', () => {
    const { result } = renderHook(() => useLimitMessages(), { wrapper: LocaleProvider });
    const names = [
      'scope_id',
      'scope_type',
      'allowance_amount',
      'effective_from',
      'effective_to',
      'reason',
      'allowance_amount',
      '__proto__',
      'constructor',
      'toString',
      'internal.context',
    ];
    const fields = names.map((field) => Object.freeze({ field, code: 'INVALID', message: marker }));
    const error = new ApiError('VALIDATION_FAILED', marker, requestId, 422, fields);
    Object.freeze(error.fieldErrors);
    Object.freeze(error);
    const feedback = limitError(error, result.current);
    expect(feedback.fields?.map((field) => field.id)).toEqual([
      'limit-target',
      'limit-scope',
      'limit-amount',
      'limit-from',
      'limit-to',
      'limit-reason',
    ]);
    expect(feedback.text).not.toContain(marker);
    expect(error.fieldErrors).toEqual(fields);
    expect(
      limitError(new ApiError('INTERNAL_ERROR', marker, requestId, 500, fields), result.current)
        .fields,
    ).toBeUndefined();
  });

  it('renders valid limit anchors and focuses the safe error summary', () => {
    const { result } = renderHook(() => useLimitMessages(), { wrapper: LocaleProvider });
    const feedback = limitError(
      new ApiError('VALIDATION_FAILED', marker, requestId, 422, [
        { field: 'reason', message: marker },
      ]),
      result.current,
    );
    render(<LimitErrorSummary error={feedback} />);
    expect(screen.getByRole('link', { name: result.current.reason })).toHaveAttribute(
      'href',
      '#limit-reason',
    );
    expect(screen.getByRole('link').closest('[tabindex="-1"]')).toHaveFocus();
    expect(document.body.textContent).not.toContain(marker);
  });

  it('binds request validation to the existing request reason field rather than the create form', () => {
    const { result } = renderHook(() => useLimitMessages(), { wrapper: LocaleProvider });
    const error = new ApiError('VALIDATION_FAILED', marker, requestId, 422, [
      { field: 'reason', message: marker },
    ]);
    const feedback = limitError(error, result.current, 'request');
    render(
      <>
        <input id="limit-request-reason" aria-label={result.current.requestReason} />
        <LimitErrorSummary error={feedback} />
      </>,
    );
    const link = screen.getByRole('link', { name: result.current.requestReason });
    expect(link).toHaveAttribute('href', '#limit-request-reason');
    expect(document.querySelector(link.getAttribute('href')!)).toBe(
      screen.getByLabelText(result.current.requestReason),
    );
    expect(feedback.text).not.toContain(marker);
  });

  it('preserves canonical tracing and omits malformed/overlong diagnostic identifiers', () => {
    expect(withErrorTrace('Safe', { code: 'INTERNAL_ERROR', requestId, status: 500 })).toBe(
      `Safe [INTERNAL_ERROR] HTTP 500 request_id=${requestId}`,
    );
    expect(withErrorTrace('Safe', { code: `${marker}\nRAW`, requestId: marker, status: 999 })).toBe(
      'Safe',
    );
    expect(
      withErrorTrace('Safe', {
        code: 'X'.repeat(65),
        requestId: `${requestId}?token=${marker}`,
        status: 500.5,
      }),
    ).toBe('Safe');
  });

  it.each([
    ['VERSION_CONFLICT', 409, 'Versi berubah. Muat ulang dan bandingkan sebelum mengirim kembali.'],
    ['STATE_CONFLICT', 409, 'Konfigurasi atau state tidak mengizinkan aksi ini.'],
    ['AUTH_SESSION_CHANGED', 401, 'Sesi berubah atau kedaluwarsa. Silakan masuk kembali.'],
    ['FORBIDDEN', 403, 'Anda tidak memiliki izin Pricing.'],
  ] as const)('retains Pricing guidance and tracing for %s', async (code, status, message) => {
    vi.mocked(fetch).mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            error: {
              code,
              message: marker,
              field_errors: [{ field: 'internal.context', message: marker }],
            },
            meta: { request_id: requestId },
          }),
          { status, headers: { 'content-type': 'application/json' } },
        ),
    );
    render(
      <LocaleProvider>
        <QueryClientProvider client={client}>
          <PricingWorkspace />
        </QueryClientProvider>
      </LocaleProvider>,
    );
    await screen.findByText(new RegExp(message.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    expect(document.body.textContent).not.toContain(marker);
    expect(document.body.textContent).toContain(`[${code}] HTTP ${status} request_id=${requestId}`);
  });

  it('localizes Pricing validation labels without showing arbitrary field names or server messages', async () => {
    vi.mocked(fetch).mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            error: {
              code: 'VALIDATION_FAILED',
              message: marker,
              field_errors: [
                { field: 'selling_price', code: 'INVALID', message: marker },
                { field: 'selling_price', message: marker },
                { field: 'unit_id', message: marker },
                { field: '__proto__', message: marker },
                { field: 'internal.context', message: marker },
              ],
            },
            meta: { request_id: requestId },
          }),
          { status: 422, headers: { 'content-type': 'application/json' } },
        ),
    );
    function LanguageControl() {
      const { setLocale } = useLocale();
      return <button onClick={() => setLocale('en-US')}>English test control</button>;
    }
    render(
      <LocaleProvider>
        <QueryClientProvider client={client}>
          <LanguageControl />
          <PricingWorkspace />
        </QueryClientProvider>
      </LocaleProvider>,
    );
    expect(
      await screen.findByText('Harga jual (decimal 2 digit): Periksa kembali isian yang ditandai.'),
    ).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'English test control' }));
    expect(
      screen.getByText('Selling price (2 decimal digits): Review the marked fields.'),
    ).toBeVisible();
    expect(screen.getAllByText('Sales unit: Review the marked fields.')).toHaveLength(1);
    expect(document.body.textContent).not.toContain(marker);
    expect(document.body.textContent).not.toContain('internal.context');
    expect(document.body.textContent).not.toContain('__proto__');
    expect(document.body.textContent).toContain(requestId);
  });
});
