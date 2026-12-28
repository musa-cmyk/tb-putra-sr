'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  ApiError,
  apiRequest,
  assertApiSession,
  bindApiSession,
  clearPendingCommands,
  contextIdentityFor,
  csrfCookie,
  refreshAccessToken,
  runSessionLogout,
  selectSessionContext,
  waitForAccessTokenRefresh,
  type ApiSessionRecovery,
  type ApiSessionSnapshot,
  type OperationalContext,
} from './lib/api';
import { LocaleProvider } from './lib/i18n';
import { ThemeInitializer } from './lib/theme';
import { OwnerDirect } from './approvals/owner-direct';
import { LoadingBar } from './components/loading-bar';
import { Tips } from './components/tidy';

export interface SessionProfile {
  user: { id: string; username: string; account_status: string; mfa_enabled: boolean };
  permissions: string[];
  roles: Array<{ id: string; code: string; name: string }>;
  effective_scopes: Array<{ scope_type: string; scope_id: string; effect: 'ALLOW' | 'DENY' }>;
  session: {
    id: string;
    version_no: number;
    mfa_level: string;
    context: {
      company_id: string;
      branch_id: string | null;
      warehouse_id: string | null;
      counter_id: string | null;
    };
  };
}

interface SessionContextValue {
  accessToken: string | null;
  profile: SessionProfile | null;
  status: 'loading' | 'anonymous' | 'authenticated';
  setAccessToken: (token: string) => Promise<void>;
  selectContext: (context: OperationalContext) => Promise<void>;
  refreshProfile: () => Promise<void>;
  logout: () => Promise<void>;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            retry: (count, error) =>
              count < 1 &&
              !(
                error instanceof ApiError &&
                [
                  'AUTHENTICATION_REQUIRED',
                  'AUTH_SESSION_CHANGED',
                  'AUTH_ACCESS_TOKEN_EXPIRED',
                  'AUTH_REFRESH_INVALID',
                  'AUTH_REFRESH_REUSED',
                  'AUTH_SESSION_REVOKED',
                  'AUTH_CSRF_FAILED',
                ].includes(error.code)
              ),
            staleTime: 15_000,
          },
        },
      }),
  );
  const [accessToken, storeAccessToken] = useState<string | null>(null);
  const [profile, setProfile] = useState<SessionProfile | null>(null);
  const [status, setStatus] = useState<SessionContextValue['status']>('loading');
  const [initialAuthority] = useState<ApiSessionSnapshot>(() => ({
    accessToken: null,
    authBoundary: crypto.randomUUID(),
    contextIdentity: 'unselected',
    contextRevision: 0,
    revision: 0,
  }));
  const authority = useRef(initialAuthority);
  const acceptedTokens = useRef(new Set<string>());
  const currentProfile = useRef<SessionProfile | null>(null);
  const profileLoad = useRef(0);

  const clearSession = useCallback(() => {
    clearPendingCommands(authority.current.authBoundary);
    authority.current = {
      accessToken: null,
      authBoundary: crypto.randomUUID(),
      contextIdentity: 'unselected',
      contextRevision: 0,
      revision: authority.current.revision + 1,
    };
    acceptedTokens.current.clear();
    currentProfile.current = null;
    profileLoad.current++;
    storeAccessToken(null);
    setProfile(null);
    setStatus('anonymous');
    queryClient.clear();
    return authority.current;
  }, [queryClient]);

  const loadProfile = useCallback(
    async (token: string, renewExpiredToken = true) => {
      const revision = authority.current.revision;
      const load = ++profileLoad.current;
      const response = await apiRequest<SessionProfile>('/api/v1/me', {
        accessToken: token,
        renewExpiredToken,
      });
      if (revision !== authority.current.revision || !authority.current.accessToken) return;
      const retained = currentProfile.current;
      if (retained?.session.id === response.data.session.id) {
        const version = response.data.session.version_no;
        // A superseding read may still be in flight. Newer authoritative versions
        // can commit now; older/equal stale results cannot overwrite them.
        if (
          version < retained.session.version_no ||
          (version === retained.session.version_no && load !== profileLoad.current)
        )
          return;
      }
      const contextIdentity = contextIdentityFor(response.data.session.context);
      if (authority.current.contextIdentity !== contextIdentity) {
        const changedContext = authority.current.contextIdentity !== 'unselected';
        authority.current = {
          ...authority.current,
          contextIdentity,
          contextRevision: authority.current.contextRevision + (changedContext ? 1 : 0),
        };
        if (changedContext) queryClient.clear();
      }
      currentProfile.current = response.data;
      setProfile(response.data);
      setStatus('authenticated');
    },
    [queryClient],
  );

  const recovery = useMemo<ApiSessionRecovery>(
    () => ({
      snapshot: () => authority.current,
      recognizesToken: (token) => acceptedTokens.current.has(token),
      acceptRefreshedToken: async (token) => {
        authority.current = {
          ...authority.current,
          accessToken: token,
          revision: authority.current.revision + 1,
        };
        acceptedTokens.current.add(token);
        storeAccessToken(token);
        // Rotation increments the backend session version. Reload its authoritative profile
        // before releasing waiters; this fresh-token check cannot start another rotation.
        await loadProfile(token, false);
      },
      clear: clearSession,
    }),
    [clearSession, loadProfile],
  );

  const installToken = useCallback(
    async (token: string, contextReplacement?: OperationalContext) => {
      if (!contextReplacement) clearPendingCommands(authority.current.authBoundary);
      authority.current = {
        accessToken: token,
        authBoundary: contextReplacement ? authority.current.authBoundary : crypto.randomUUID(),
        contextIdentity: contextReplacement ? contextIdentityFor(contextReplacement) : 'unselected',
        contextRevision: contextReplacement ? authority.current.contextRevision + 1 : 0,
        revision: authority.current.revision + 1,
      };
      acceptedTokens.current = new Set([token]);
      currentProfile.current = null;
      profileLoad.current++;
      storeAccessToken(token);
      setProfile(null);
      setStatus('loading');
      queryClient.clear();
      await loadProfile(token);
    },
    [loadProfile, queryClient],
  );

  const setAccessToken = useCallback((token: string) => installToken(token), [installToken]);

  const selectContext = useCallback(
    async (context: OperationalContext) => {
      const snapshot = authority.current;
      const current = currentProfile.current;
      if (!snapshot.accessToken || !current) {
        throw new ApiError('AUTHENTICATION_REQUIRED', 'Silakan masuk kembali.');
      }
      const response = await selectSessionContext(
        context,
        snapshot.accessToken,
        current.session.version_no,
        () => currentProfile.current?.session.version_no ?? 0,
      );
      assertApiSession(recovery, snapshot);
      await installToken(response.data.access_token, context);
    },
    [installToken, recovery],
  );

  const refreshProfile = useCallback(async () => {
    const token = authority.current.accessToken;
    if (token) await loadProfile(token);
  }, [loadProfile]);

  const logout = useCallback(async () => {
    const token = authority.current.accessToken;
    const cleared = clearSession();
    await runSessionLogout(async () => {
      try {
        await waitForAccessTokenRefresh();
        await apiRequest('/api/v1/auth/logout', {
          method: 'POST',
          ...(token ? { accessToken: token } : {}),
          idempotent: true,
          csrf: Boolean(csrfCookie()),
        });
      } finally {
        if (authority.current.revision === cleared.revision) clearSession();
      }
    });
  }, [clearSession]);

  useEffect(() => {
    const unbind = bindApiSession(recovery);
    let mounted = true;
    if (!csrfCookie()) {
      setStatus('anonymous');
      return unbind;
    }
    const snapshot = authority.current;
    void refreshAccessToken(recovery).catch(() => {
      if (
        mounted &&
        authority.current.authBoundary === snapshot.authBoundary &&
        authority.current.contextRevision === snapshot.contextRevision
      )
        clearSession();
    });
    return () => {
      mounted = false;
      unbind();
    };
  }, [clearSession, recovery]);

  const value = useMemo(
    () => ({ accessToken, profile, status, setAccessToken, selectContext, refreshProfile, logout }),
    [accessToken, profile, status, setAccessToken, selectContext, refreshProfile, logout],
  );
  return (
    <LocaleProvider>
      <ThemeInitializer />
      <QueryClientProvider client={queryClient}>
        <SessionContext.Provider value={value}>
          {children}
          <LoadingBar />
          <Tips />
          {status === 'authenticated' && profile?.permissions?.includes('approval.owner.direct') ? (
            <OwnerDirect />
          ) : null}
        </SessionContext.Provider>
      </QueryClientProvider>
    </LocaleProvider>
  );
}

export function useSession(): SessionContextValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error('useSession must be used within Providers');
  return value;
}
