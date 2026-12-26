// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApprovalDetailContent } from '../app/approvals/[approvalId]/approval-detail-workspace';
import { ApprovalInboxContent } from '../app/approvals/approval-inbox-workspace';
import type {
  ApprovalAction,
  ApprovalDetail,
  ApprovalListItem,
} from '../app/approvals/approval-ui';
import { LocaleProvider } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';

const companyId = '40000000-0000-4000-8000-000000000001';
const approvalId = '40000000-0000-4000-8000-000000000002';
const roleId = '40000000-0000-4000-8000-000000000003';

const sessionState = vi.hoisted(() => ({
  accessToken: 'approval-token',
  profile: {
    user: {
      id: '40000000-0000-4000-8000-000000000004',
      username: 'checker',
      account_status: 'ACTIVE',
      mfa_enabled: false,
    },
    permissions: ['approval.request.read', 'approval.action.create'],
    roles: [],
    effective_scopes: [],
    session: {
      id: '40000000-0000-4000-8000-000000000005',
      version_no: 1,
      mfa_level: 'NONE',
      context: {
        company_id: '40000000-0000-4000-8000-000000000001',
        branch_id: null,
        warehouse_id: null,
        counter_id: null,
      },
    },
  },
}));

vi.mock('../app/providers', () => ({ useSession: () => sessionState }));

function envelope(data: unknown, nextCursor: string | null = null) {
  return {
    data,
    meta: {
      request_id: '40000000-0000-4000-8000-000000000006',
      server_time: '2026-09-20T01:00:00.000Z',
      page_size: Array.isArray(data) ? data.length : undefined,
      next_cursor: nextCursor,
    },
  };
}

function json(data: unknown, status = 200) {
  return Promise.resolve(
    new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } }),
  );
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function requestBody(init?: RequestInit): unknown {
  if (typeof init?.body !== 'string') throw new Error('Expected a JSON request body');
  return JSON.parse(init.body) as unknown;
}

const listItem: ApprovalListItem = {
  id: approvalId,
  document_no: 'APR-2026-0001',
  status: 'PENDING',
  effective_status: 'PENDING',
  version_no: 3,
  maker: {
    id: '40000000-0000-4000-8000-000000000007',
    username: 'maker',
    full_name: 'Pembuat Permintaan',
  },
  requested_at: '2026-09-20T00:00:00.000Z',
  subject_type: 'test.safe_subject',
  subject_id: '40000000-0000-4000-8000-000000000008',
  subject_summary: { nama: 'Perubahan aman' },
  action_code: 'test.safe_subject.change',
  scope: { type: 'COMPANY', id: companyId },
  current_step_no: 1,
  current_approver_role_id: roleId,
  step_started_at: '2026-09-20T00:00:00.000Z',
  sla_due_at: '2026-09-20T00:30:00.000Z',
  is_overdue: true,
  expires_at: '2026-09-21T00:00:00.000Z',
  is_expired: false,
  is_actionable: true,
  permitted_actions: ['APPROVE', 'REJECT', 'RETURN', 'CANCEL'],
};

function makeDetail(overrides: Partial<ApprovalDetail> = {}): ApprovalDetail {
  return {
    ...listItem,
    approval_policy: {
      id: '40000000-0000-4000-8000-000000000009',
      version_no: 2,
      module: 'test',
      action_code: listItem.action_code,
      scope_type: 'COMPANY',
      scope_id: companyId,
      matched_conditions: { threshold: 'safe' },
      effective_from: '2026-09-01T00:00:00.000Z',
      effective_to: null,
      expires_after_minutes: 1440,
    },
    steps: [
      {
        step_no: 1,
        approver_role_id: roleId,
        min_approvals: 1,
        allow_self_approval: false,
        sla_minutes: 30,
        approval_count: 0,
        is_complete: false,
        is_current: true,
      },
    ],
    proposed_change: { perubahan: 'Nilai aman dari adapter' },
    current_subject: { status: 'Aktif' },
    action_history: [],
    ...overrides,
  };
}

function Wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <LocaleProvider>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </LocaleProvider>
  );
}

describe('APR-01 approval UI', () => {
  let apiSession: ReturnType<typeof bindAuthenticatedApiSession>;

  beforeEach(() => {
    localStorage.clear();
    sessionState.profile.permissions = ['approval.request.read', 'approval.action.create'];
    apiSession = bindAuthenticatedApiSession(sessionState);
  });

  afterEach(() => {
    cleanup();
    apiSession.dispose();
    vi.restoreAllMocks();
  });

  it('renders the inbox, visibility modes, canonical filters, stable pagination, and safe summary', async () => {
    const paths: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = new URL(requestUrl(input), 'http://local.test');
      paths.push(`${url.pathname}${url.search}`);
      const next = url.searchParams.has('cursor') ? null : 'opaque-next';
      return json(envelope([listItem], next));
    });
    const user = userEvent.setup();
    render(<ApprovalInboxContent />, { wrapper: Wrapper });

    expect(await screen.findByText('APR-2026-0001')).toBeVisible();
    expect(screen.getByText('Perubahan aman')).toBeVisible();
    expect(screen.getByText(/Melewati SLA/)).toBeVisible();
    expect(screen.queryByText('proposed_payload_json')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Diajukan oleh saya' }));
    await waitFor(() => expect(paths.at(-1)).toContain('visibility=REQUESTED_BY_ME'));

    await user.type(screen.getByLabelText('Jenis subjek'), 'test.safe_subject');
    await user.selectOptions(screen.getByLabelText('Status'), 'PENDING');
    await user.click(screen.getByRole('button', { name: 'Terapkan filter' }));
    await waitFor(() => {
      expect(paths.at(-1)).toContain('subject_type=test.safe_subject');
      expect(paths.at(-1)).toContain('status=PENDING');
    });

    await user.click(screen.getByRole('button', { name: 'Halaman berikutnya' }));
    await waitFor(() => expect(paths.at(-1)).toContain('cursor=opaque-next'));
    expect(screen.getByRole('button', { name: 'Halaman sebelumnya' })).toBeEnabled();
  });

  it.each<ApprovalAction>(['APPROVE', 'REJECT', 'RETURN', 'CANCEL'])(
    'submits %s with expected version, permission hint, and idempotency',
    async (action) => {
      const requests: Array<{ body: unknown; idempotency: string | null }> = [];
      let terminal = false;
      vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => {
        if (init?.method === 'POST') {
          requests.push({
            body: requestBody(init),
            idempotency: new Headers(init.headers).get('Idempotency-Key'),
          });
          terminal = true;
          return json(
            envelope({
              action: { id: 'action-id' },
              approval: { id: approvalId, status: 'APPROVED', version_no: 4 },
              subject: {},
              correlation_id: 'correlation-id',
            }),
            201,
          );
        }
        return json(
          envelope(
            terminal
              ? makeDetail({
                  status: 'APPROVED',
                  effective_status: 'APPROVED',
                  version_no: 4,
                  is_actionable: false,
                  permitted_actions: [],
                })
              : makeDetail(),
          ),
        );
      });
      const user = userEvent.setup();
      render(<ApprovalDetailContent approvalId={approvalId} />, { wrapper: Wrapper });
      const actionName =
        action === 'APPROVE'
          ? 'Setujui'
          : action === 'REJECT'
            ? 'Tolak'
            : action === 'RETURN'
              ? 'Kembalikan untuk revisi'
              : 'Batalkan permintaan';
      await user.click(await screen.findByRole('button', { name: actionName }));
      if (action === 'REJECT' || action === 'RETURN') {
        const comment = screen.getByLabelText('Komentar keputusan');
        expect(comment).toHaveFocus();
        await user.type(comment, 'Alasan keputusan yang sah');
      } else {
        expect(screen.getByRole('button', { name: 'Konfirmasi tindakan' })).toHaveFocus();
      }
      await user.click(screen.getByRole('button', { name: 'Konfirmasi tindakan' }));

      expect(await screen.findByText('Tindakan persetujuan berhasil dicatat.')).toBeVisible();
      expect(requests).toHaveLength(1);
      expect(requests[0]?.body).toMatchObject({ action, expected_version: 3 });
      expect(requests[0]?.idempotency).toBeTruthy();
      await waitFor(() =>
        expect(
          screen.getByText('Tindakan persetujuan berhasil dicatat.').parentElement,
        ).toHaveFocus(),
      );
    },
  );

  it('requires and preserves a reject comment before submitting', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() => json(envelope(makeDetail())));
    const user = userEvent.setup();
    render(<ApprovalDetailContent approvalId={approvalId} />, { wrapper: Wrapper });
    await user.click(await screen.findByRole('button', { name: 'Tolak' }));
    await user.click(screen.getByRole('button', { name: 'Konfirmasi tindakan' }));
    expect(await screen.findByText('Komentar wajib diisi untuk tindakan ini.')).toBeVisible();
    expect(screen.getByLabelText('Komentar keputusan')).toHaveFocus();
    expect(fetchSpy.mock.calls.some(([input]) => requestUrl(input).endsWith('/actions'))).toBe(
      false,
    );
  });

  it('OWNER-DIRECT-01: one’s own request offers only a direct approval with a reason', async () => {
    const own = {
      ...listItem.maker,
      id: sessionState.profile.user.id,
    };
    const bodies: unknown[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      if (requestUrl(input).endsWith('/actions')) {
        bodies.push(requestBody(init));
        return json(envelope({}));
      }
      return json(envelope(makeDetail({ maker: own, permitted_actions: ['APPROVE'] })));
    });
    render(<ApprovalDetailContent approvalId={approvalId} />, { wrapper: Wrapper });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Berlakukan langsung' }));
    expect(screen.queryByRole('button', { name: 'Tolak' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Konfirmasi tindakan' }));
    expect(screen.getByRole('alert')).toBeVisible();
    expect(bodies).toEqual([]);
    await user.type(screen.getByLabelText('Alasan'), 'Harga pabrik naik');
    await user.click(screen.getByRole('button', { name: 'Konfirmasi tindakan' }));
    await waitFor(() =>
      expect(bodies).toEqual([
        { action: 'APPROVE', comment: 'Harga pabrik naik', expected_version: 3 },
      ]),
    );
  });

  it('reloads safely on VERSION_CONFLICT without silently retrying the decision', async () => {
    let reads = 0;
    const posts: unknown[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      if (init?.method === 'POST') {
        posts.push(requestBody(init));
        return json(
          {
            error: { code: 'VERSION_CONFLICT', message: 'stale' },
            meta: { request_id: 'conflict-request' },
          },
          409,
        );
      }
      reads += 1;
      return json(envelope(makeDetail(reads > 1 ? { version_no: 4 } : {})));
    });
    const user = userEvent.setup();
    render(<ApprovalDetailContent approvalId={approvalId} />, { wrapper: Wrapper });
    await user.click(await screen.findByRole('button', { name: 'Setujui' }));
    await user.click(screen.getByRole('button', { name: 'Konfirmasi tindakan' }));

    expect(await screen.findByText(/VERSION_CONFLICT/)).toBeVisible();
    await waitFor(() =>
      expect(
        screen.getByText(
          (_text, element) =>
            element?.tagName === 'DD' && Boolean(element.textContent?.startsWith('v4')),
        ),
      ).toBeVisible(),
    );
    expect(posts).toHaveLength(1);
  });

  it('renders expired, forbidden, and safely redacted detail states', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      json(
        envelope(
          makeDetail({
            status: 'EXPIRED',
            effective_status: 'EXPIRED',
            is_expired: true,
            is_actionable: false,
            permitted_actions: [],
            proposed_change: { aman: 'ditampilkan' },
          }),
        ),
      ),
    );
    const { unmount } = render(<ApprovalDetailContent approvalId={approvalId} />, {
      wrapper: Wrapper,
    });
    expect(
      await screen.findByText('Permintaan telah kedaluwarsa dan tidak dapat ditindak.'),
    ).toBeVisible();
    expect(screen.getByText('ditampilkan')).toBeVisible();
    expect(screen.queryByText(/proposed_payload_json/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Setujui' })).not.toBeInTheDocument();
    unmount();

    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      json(
        {
          error: { code: 'SCOPE_FORBIDDEN', message: 'hidden' },
          meta: { request_id: 'hidden-request' },
        },
        403,
      ),
    );
    render(<ApprovalDetailContent approvalId={approvalId} />, { wrapper: Wrapper });
    const alert = await screen.findByRole('alert');
    expect(
      within(alert).getByText('Anda tidak diizinkan melihat permintaan persetujuan ini.'),
    ).toBeVisible();
    expect(screen.queryByText('APR-2026-0001')).not.toBeInTheDocument();
  });

  it('distinguishes an empty inbox from a filtered-empty result', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => json(envelope([])));
    const user = userEvent.setup();
    render(<ApprovalInboxContent />, { wrapper: Wrapper });
    expect(
      await screen.findByText('Tidak ada permintaan persetujuan yang ditugaskan.'),
    ).toBeVisible();
    await user.selectOptions(screen.getByLabelText('Status'), 'REJECTED');
    await user.click(screen.getByRole('button', { name: 'Terapkan filter' }));
    expect(
      await screen.findByText('Tidak ada permintaan yang cocok dengan filter ini.'),
    ).toBeVisible();
  });

  it('hides action controls when the actor has read-only permission', async () => {
    sessionState.profile.permissions = ['approval.request.read'];
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => json(envelope(makeDetail())));
    render(<ApprovalDetailContent approvalId={approvalId} />, { wrapper: Wrapper });
    expect(
      await screen.findByText(
        'Anda memiliki akses baca, tetapi tidak memiliki izin membuat tindakan.',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Setujui' })).not.toBeInTheDocument();
  });

  it('shows a non-enumerating not-found state', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      json(
        {
          error: { code: 'RESOURCE_NOT_FOUND', message: 'hidden' },
          meta: { request_id: 'not-found-request' },
        },
        404,
      ),
    );
    render(<ApprovalDetailContent approvalId={approvalId} />, { wrapper: Wrapper });
    expect(
      await screen.findByText('Permintaan tidak ditemukan atau di luar akses Anda.'),
    ).toBeVisible();
    expect(screen.queryByText('APR-2026-0001')).not.toBeInTheDocument();
  });

  it('offers an idempotent retry when the network result is unknown', async () => {
    const keys: string[] = [];
    let postAttempts = 0;
    let terminal = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      if (init?.method === 'POST') {
        postAttempts += 1;
        keys.push(new Headers(init.headers).get('Idempotency-Key') ?? '');
        if (postAttempts === 1) return Promise.reject(new Error('connection reset'));
        terminal = true;
        return json(
          envelope({
            action: { id: 'action-id' },
            approval: { id: approvalId, status: 'APPROVED', version_no: 4 },
            subject: {},
            correlation_id: 'correlation-id',
          }),
          201,
        );
      }
      return json(
        envelope(
          terminal
            ? makeDetail({
                status: 'APPROVED',
                effective_status: 'APPROVED',
                version_no: 4,
                is_actionable: false,
                permitted_actions: [],
              })
            : makeDetail(),
        ),
      );
    });
    const user = userEvent.setup();
    render(<ApprovalDetailContent approvalId={approvalId} />, { wrapper: Wrapper });
    await user.click(await screen.findByRole('button', { name: 'Setujui' }));
    await user.click(screen.getByRole('button', { name: 'Konfirmasi tindakan' }));
    expect(await screen.findByText(/Hasilnya belum pasti karena jaringan/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Ulangi tindakan yang sama' }));
    expect(await screen.findByText('Tindakan persetujuan berhasil dicatat.')).toBeVisible();
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
  });

  it('AC-APR guard: closes an existing confirmation when action permission is removed', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => json(envelope(makeDetail())));
    const user = userEvent.setup();
    const view = render(<ApprovalDetailContent approvalId={approvalId} />, { wrapper: Wrapper });
    await user.click(await screen.findByRole('button', { name: 'Setujui' }));
    expect(screen.getByRole('button', { name: 'Konfirmasi tindakan' })).toBeEnabled();
    sessionState.profile.permissions = ['approval.request.read'];
    view.rerender(<ApprovalDetailContent approvalId={approvalId} />);
    await screen.findByText(
      'Anda memiliki akses baca, tetapi tidak memiliki izin membuat tindakan.',
    );
    expect(screen.queryByRole('button', { name: 'Konfirmasi tindakan' })).not.toBeInTheDocument();
  });

  it.each(['VERSION_CONFLICT', 'STATE_CONFLICT'])(
    'AC-APR guard: %s cancels the stale confirmation after actions become unavailable',
    async (code) => {
      let reads = 0;
      const posts: unknown[] = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => {
        if (init?.method === 'POST') {
          posts.push(requestBody(init));
          return json(
            { error: { code, message: 'conflict' }, meta: { request_id: 'synthetic' } },
            409,
          );
        }
        return json(
          envelope(
            makeDetail(
              ++reads > 1
                ? {
                    version_no: 4,
                    is_actionable: false,
                    permitted_actions: [],
                  }
                : {},
            ),
          ),
        );
      });
      const user = userEvent.setup();
      render(<ApprovalDetailContent approvalId={approvalId} />, { wrapper: Wrapper });
      await user.click(await screen.findByRole('button', { name: 'Setujui' }));
      await user.click(screen.getByRole('button', { name: 'Konfirmasi tindakan' }));
      await screen.findByText(new RegExp(code));
      await waitFor(() => expect(screen.getAllByText(/v4/)[0]).toBeVisible());
      expect(screen.queryByRole('button', { name: 'Konfirmasi tindakan' })).not.toBeInTheDocument();
      expect(posts).toHaveLength(1);
    },
  );

  it('AC-APR guard: background version change invalidates a confirmation even if the action remains permitted', async () => {
    let version = 3;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <LocaleProvider>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </LocaleProvider>
    );
    vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      json(envelope(makeDetail({ version_no: version }))),
    );
    const user = userEvent.setup();
    render(<ApprovalDetailContent approvalId={approvalId} />, { wrapper });
    await user.click(await screen.findByRole('button', { name: 'Setujui' }));
    version = 4;
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['approval-request'] });
    });
    await waitFor(() =>
      expect(
        screen.getByText(
          (_text, element) =>
            element?.tagName === 'DD' && Boolean(element.textContent?.startsWith('v4')),
        ),
      ).toBeVisible(),
    );
    expect(screen.queryByRole('button', { name: 'Konfirmasi tindakan' })).not.toBeInTheDocument();
  });

  it('AC-APR guard: unknown-result replay retains the original body, version and idempotency intent', async () => {
    let version = 3;
    const posts: Array<{ body: unknown; key: string | null }> = [];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <LocaleProvider>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </LocaleProvider>
    );
    vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => {
      if (init?.method === 'POST') {
        posts.push({
          body: requestBody(init),
          key: new Headers(init.headers).get('Idempotency-Key'),
        });
        if (posts.length === 1) return Promise.reject(new Error('synthetic connection reset'));
        return json(
          envelope({
            action: { id: 'synthetic-action' },
            approval: { id: approvalId, status: 'REJECTED', version_no: 4 },
            subject: {},
            correlation_id: 'synthetic',
          }),
          201,
        );
      }
      return json(envelope(makeDetail({ version_no: version })));
    });
    const user = userEvent.setup();
    render(<ApprovalDetailContent approvalId={approvalId} />, { wrapper });
    await user.click(await screen.findByRole('button', { name: 'Tolak' }));
    await user.type(screen.getByLabelText('Komentar keputusan'), 'Alasan asli');
    await user.click(screen.getByRole('button', { name: 'Konfirmasi tindakan' }));
    await screen.findByText(/Hasilnya belum pasti karena jaringan/);
    version = 4;
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['approval-request'] });
    });
    await user.click(screen.getByRole('button', { name: 'Ulangi tindakan yang sama' }));
    await screen.findByText('Tindakan persetujuan berhasil dicatat.');
    expect(posts).toHaveLength(2);
    expect(posts[1]?.body).toEqual(posts[0]?.body);
    expect(posts[1]?.key).toBe(posts[0]?.key);
  });

  it('AC-APR guard: an in-flight decision locks other choices and the submitted comment', async () => {
    let finishPost: (() => void) | undefined;
    vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => {
      if (init?.method === 'POST')
        return new Promise<Response>((accept) => {
          finishPost = () =>
            accept(
              new Response(
                JSON.stringify(
                  envelope({
                    action: { id: 'synthetic' },
                    approval: { id: approvalId, status: 'REJECTED', version_no: 4 },
                    subject: {},
                    correlation_id: 'synthetic',
                  }),
                ),
                { status: 201, headers: { 'content-type': 'application/json' } },
              ),
            );
        });
      return json(envelope(makeDetail()));
    });
    const user = userEvent.setup();
    render(<ApprovalDetailContent approvalId={approvalId} />, { wrapper: Wrapper });
    await user.click(await screen.findByRole('button', { name: 'Tolak' }));
    await user.type(screen.getByLabelText('Komentar keputusan'), 'Alasan asli');
    await user.click(screen.getByRole('button', { name: 'Konfirmasi tindakan' }));
    try {
      expect(screen.getByRole('button', { name: 'Setujui' })).toBeDisabled();
      expect(screen.getByLabelText('Komentar keputusan')).toBeDisabled();
    } finally {
      await act(async () => {
        finishPost?.();
      });
    }
  });

  it('AC-APR guard: changing the approval resource drops the previous confirmation', async () => {
    const otherId = '40000000-0000-4000-8000-000000000099';
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) =>
      json(
        envelope(
          requestUrl(input).includes(otherId)
            ? makeDetail({ id: otherId, document_no: 'APR-2026-0002' })
            : makeDetail(),
        ),
      ),
    );
    const user = userEvent.setup();
    const view = render(<ApprovalDetailContent approvalId={approvalId} />, { wrapper: Wrapper });
    await user.click(await screen.findByRole('button', { name: 'Setujui' }));
    view.rerender(<ApprovalDetailContent approvalId={otherId} />);
    await screen.findByRole('heading', { name: 'APR-2026-0002' });
    expect(screen.queryByRole('button', { name: 'Konfirmasi tindakan' })).not.toBeInTheDocument();
  });
});
