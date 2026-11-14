// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AuditPage from '../app/admin/audit/page';
import { LanguageSwitch, LocaleProvider } from '../app/lib/i18n';

const requestId = '79000000-0000-4000-8000-000000000001';
const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-audit-copy-read-token',
  profile: {
    permissions: ['audit.read'],
    user: { id: '79000000-0000-4000-8000-000000000002' },
    session: {
      id: '79000000-0000-4000-8000-000000000003',
      context: { company_id: '79000000-0000-4000-8000-000000000004' },
    },
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock('../app/components/app-header', () => ({ AppHeader: () => <LanguageSwitch /> }));
let client: QueryClient;
let rows: ReturnType<typeof row>[];
let queryCalls: URL[];
let clipboardDescriptor: PropertyDescriptor | undefined;
function row(id: string, request: unknown = requestId) {
  return {
    id,
    request_id: request,
    action: id,
    occurred_at: '2026-11-01T00:00:00.000Z',
    actor_type: 'USER',
    actor_user_id: null,
    entity_type: 'category',
    entity_id: '79000000-0000-4000-8000-000000000005',
    before_json: { private: 'DO_NOT_COPY_BEFORE' },
    after_json: { private: 'DO_NOT_COPY_AFTER' },
  };
}
function mount() {
  return render(
    <QueryClientProvider client={client}>
      <LocaleProvider>
        <AuditPage />
      </LocaleProvider>
    </QueryClientProvider>,
  );
}
function setupClipboard() {
  const user = userEvent.setup();
  const write = vi.fn<(value: string) => Promise<void>>().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: write },
  });
  return { user, write };
}
function copyButton(id = requestId) {
  return screen.getByRole('button', { name: `Salin Request ID ${id}` });
}
beforeEach(() => {
  localStorage.clear();
  session.profile.permissions = ['audit.read'];
  rows = [row('synthetic.action')];
  queryCalls = [];
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    queryCalls.push(
      new URL(input instanceof Request ? input.url : String(input), 'http://localhost'),
    );
    return new Response(
      JSON.stringify({
        data: rows,
        meta: {
          next_cursor: queryCalls.at(-1)!.searchParams.has('cursor') ? null : 'cursor2',
          request_id: requestId,
        },
      }),
      { headers: { 'content-type': 'application/json' } },
    );
  });
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
  if (clipboardDescriptor) Object.defineProperty(navigator, 'clipboard', clipboardDescriptor);
  else Reflect.deleteProperty(navigator, 'clipboard');
});

describe('AUD-01 / AC-AUD-01-01 / PRD-RPT-003 copy request ID', () => {
  it('repro: offers an explicit copy action and copies only the visible Request ID after a click', async () => {
    const { user, write } = setupClipboard();
    mount();
    await screen.findByText('synthetic.action');
    expect(write).not.toHaveBeenCalled();
    await user.click(copyButton());
    expect(write).toHaveBeenCalledExactlyOnceWith(requestId);
    expect(await screen.findByRole('status')).toHaveTextContent('Request ID berhasil disalin.');
    expect(document.body.textContent).not.toContain('DO_NOT_COPY_BEFORE');
    expect(document.body.textContent).not.toContain('DO_NOT_COPY_AFTER');
    expect(queryCalls).toHaveLength(1);
  });

  it.each(['{Enter}', ' '] as const)('supports native keyboard activation with %s', async (key) => {
    const { user, write } = setupClipboard();
    mount();
    await screen.findByText('synthetic.action');
    const button = copyButton();
    button.focus();
    expect(button).toHaveFocus();
    await user.keyboard(key);
    await waitFor(() => expect(write).toHaveBeenCalledExactlyOnceWith(requestId));
    expect(await screen.findByRole('status')).toHaveTextContent('Request ID berhasil disalin.');
  });

  it.each(['reject', 'throw'] as const)(
    'reports clipboard %s safely and retries only after another gesture',
    async (mode) => {
      const { user, write } = setupClipboard();
      if (mode === 'reject')
        write.mockRejectedValueOnce(new Error('SYNTHETIC_PRIVATE_CLIPBOARD_ERROR'));
      else
        write.mockImplementationOnce(() => {
          throw new Error('SYNTHETIC_PRIVATE_CLIPBOARD_ERROR');
        });
      mount();
      await screen.findByText('synthetic.action');
      await user.click(copyButton());
      expect(await screen.findByRole('status')).toHaveTextContent(
        'Request ID tidak dapat disalin.',
      );
      expect(document.body.textContent).not.toContain('SYNTHETIC_PRIVATE_CLIPBOARD_ERROR');
      expect(write).toHaveBeenCalledTimes(1);
      await user.click(copyButton());
      await waitFor(() =>
        expect(screen.getByRole('status')).toHaveTextContent('Request ID berhasil disalin.'),
      );
      expect(write).toHaveBeenNthCalledWith(2, requestId);
      expect(queryCalls).toHaveLength(1);
    },
  );

  it('reports an unavailable Clipboard API without invoking an alternative copy path', async () => {
    const { user, write } = setupClipboard();
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    mount();
    await screen.findByText('synthetic.action');
    await user.click(copyButton());
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Penyalinan otomatis tidak tersedia.',
    );
    expect(write).not.toHaveBeenCalled();
    expect(queryCalls).toHaveLength(1);
  });

  it.each([
    ['null', null],
    ['empty', ''],
    ['blank', '   '],
    ['over varchar limit', 'X'.repeat(97)],
    ['newline', 'line\nid'],
    ['control', 'id\u0000'],
    ['wrong numeric type', 42],
    ['wrong object type', { value: requestId }],
  ])('disables copying an invalid Request ID: %s', async (_label, value) => {
    const { write } = setupClipboard();
    rows = [row('synthetic.action', value)];
    mount();
    await screen.findByText('synthetic.action');
    const button = screen.getByRole('button', { name: 'Salin Request ID' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute(
      'title',
      'Request ID tidak tersedia atau tidak valid untuk disalin.',
    );
    expect(write).not.toHaveBeenCalled();
  });

  it.each(['legacy.Trace-1:a', ' trace-id ', 'Opaque-東京', '😀'.repeat(96)])(
    'copies valid opaque IDs verbatim within varchar(96): %s',
    async (value) => {
      const { user, write } = setupClipboard();
      rows = [row('synthetic.action', value)];
      mount();
      await screen.findByText('synthetic.action');
      await user.click(screen.getByRole('button', { name: /^Salin Request ID/ }));
      expect(write).toHaveBeenCalledExactlyOnceWith(value);
    },
  );

  it('blocks repeated activation while a copy is pending and announces its completion', async () => {
    const { user, write } = setupClipboard();
    let finish!: () => void;
    write.mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    mount();
    await screen.findByText('synthetic.action');
    await user.dblClick(copyButton());
    expect(write).toHaveBeenCalledTimes(1);
    expect(copyButton()).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('Menyalin Request ID.');
    await act(async () => finish());
    expect(screen.getByRole('status')).toHaveTextContent('Request ID berhasil disalin.');
    expect(copyButton()).toBeEnabled();
  });

  it('uses current ID/EN feedback through pending, failure and manual retry', async () => {
    const { user, write } = setupClipboard();
    let reject!: (reason: Error) => void;
    write.mockReturnValueOnce(
      new Promise<void>((_resolve, fail) => {
        reject = fail;
      }),
    );
    mount();
    await screen.findByText('synthetic.action');
    await user.click(copyButton());
    await user.selectOptions(screen.getByRole('combobox', { name: 'Bahasa' }), 'en-US');
    expect(screen.getByRole('status')).toHaveTextContent('Copying Request ID.');
    await act(async () => reject(new Error('SYNTHETIC_PRIVATE_CLIPBOARD_ERROR')));
    expect(screen.getByRole('status')).toHaveTextContent('Request ID could not be copied.');
    await user.click(screen.getByRole('button', { name: `Copy Request ID ${requestId}` }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Request ID copied.'));
    expect(document.body.textContent).not.toContain('SYNTHETIC_PRIVATE_CLIPBOARD_ERROR');
    expect(write).toHaveBeenCalledTimes(2);
    expect(queryCalls).toHaveLength(1);
  });

  it('preserves the applied audit filter/page and copies the selected row only', async () => {
    const { user, write } = setupClipboard();
    rows = [row('first.action', requestId), row('second.action', 'trace-second')];
    mount();
    await screen.findByText('first.action');
    await user.type(screen.getByLabelText('Aksi audit'), 'master.changed');
    await user.click(screen.getByRole('button', { name: 'Terapkan filter' }));
    await waitFor(() =>
      expect(queryCalls.at(-1)?.searchParams.get('action')).toBe('master.changed'),
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Halaman berikutnya' })).toBeEnabled(),
    );
    await user.click(screen.getByRole('button', { name: 'Halaman berikutnya' }));
    await waitFor(() => expect(screen.getByText('Halaman 2')).toBeVisible());
    const count = queryCalls.length;
    const tableRow = screen.getByText('second.action').closest('tr')!;
    await user.click(
      within(tableRow).getByRole('button', { name: 'Salin Request ID trace-second' }),
    );
    expect(write).toHaveBeenCalledExactlyOnceWith('trace-second');
    expect(screen.getByLabelText('Aksi audit')).toHaveValue('master.changed');
    expect(screen.getByText('Halaman 2')).toBeVisible();
    expect(queryCalls).toHaveLength(count);
    expect(queryCalls.at(-1)?.searchParams.get('cursor')).toBe('cursor2');
  });

  it('does not show late copy feedback on a replacement audit row', async () => {
    const { user, write } = setupClipboard();
    let finish!: () => void;
    write.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    mount();
    await screen.findByText('synthetic.action');
    await user.click(copyButton());
    rows = [row('new.action', 'new-trace')];
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['audit'] });
    });
    await screen.findByText('new.action');
    await act(async () => finish());
    expect(screen.queryByText('Request ID berhasil disalin.')).not.toBeInTheDocument();
    expect(copyButton('new-trace')).toBeEnabled();
    expect(write).toHaveBeenCalledExactlyOnceWith(requestId);
  });

  it('removes copy actions when audit read access is revoked', async () => {
    const { write } = setupClipboard();
    const view = mount();
    await screen.findByText('synthetic.action');
    session.profile.permissions = [];
    view.rerender(
      <QueryClientProvider client={client}>
        <LocaleProvider>
          <AuditPage />
        </LocaleProvider>
      </QueryClientProvider>,
    );
    expect(screen.queryByRole('button', { name: /^Salin Request ID/ })).not.toBeInTheDocument();
    expect(write).not.toHaveBeenCalled();
    expect(queryCalls).toHaveLength(1);
  });
});
