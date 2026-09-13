'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { apiRequest, csrfCookie } from './lib/api';
import { LocaleProvider } from './lib/i18n';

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
  refreshProfile: () => Promise<void>;
  logout: () => Promise<void>;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 15_000 } } }),
  );
  const [accessToken, storeAccessToken] = useState<string | null>(null);
  const [profile, setProfile] = useState<SessionProfile | null>(null);
  const [status, setStatus] = useState<SessionContextValue['status']>('loading');

  const loadProfile = useCallback(async (token: string) => {
    const response = await apiRequest<SessionProfile>('/api/v1/me', { accessToken: token });
    setProfile(response.data);
    setStatus('authenticated');
  }, []);

  const setAccessToken = useCallback(
    async (token: string) => {
      storeAccessToken(token);
      await loadProfile(token);
    },
    [loadProfile],
  );

  const refreshProfile = useCallback(async () => {
    if (!accessToken) return;
    await loadProfile(accessToken);
  }, [accessToken, loadProfile]);

  const logout = useCallback(async () => {
    try {
      await apiRequest('/api/v1/auth/logout', {
        method: 'POST',
        ...(accessToken ? { accessToken } : {}),
        idempotent: true,
        csrf: Boolean(csrfCookie()),
      });
    } finally {
      storeAccessToken(null);
      setProfile(null);
      setStatus('anonymous');
      queryClient.clear();
    }
  }, [accessToken, queryClient]);

  useEffect(() => {
    if (!csrfCookie()) {
      setStatus('anonymous');
      return;
    }
    void apiRequest<{ access_token: string }>('/api/v1/auth/refresh', {
      method: 'POST',
      body: {},
      idempotent: true,
      csrf: true,
    })
      .then((response) => setAccessToken(response.data.access_token))
      .catch(() => {
        storeAccessToken(null);
        setProfile(null);
        setStatus('anonymous');
      });
  }, [setAccessToken]);

  const value = useMemo(
    () => ({ accessToken, profile, status, setAccessToken, refreshProfile, logout }),
    [accessToken, profile, status, setAccessToken, refreshProfile, logout],
  );
  return (
    <LocaleProvider>
      <QueryClientProvider client={queryClient}>
        <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
      </QueryClientProvider>
    </LocaleProvider>
  );
}

export function useSession(): SessionContextValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error('useSession must be used within Providers');
  return value;
}
