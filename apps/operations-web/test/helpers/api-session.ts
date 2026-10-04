import {
  apiRequest,
  bindApiSession,
  clearPendingCommands,
  contextIdentityFor,
  type ApiSessionRecovery,
  type ApiSessionSnapshot,
  type OperationalContext,
} from '../../app/lib/api';

interface MockProfile {
  session: {
    context: Pick<OperationalContext, 'company_id'> & Partial<OperationalContext>;
  };
}

function profileContextIdentity(profile: MockProfile): string {
  const context = profile.session.context;
  return contextIdentityFor({
    company_id: context.company_id,
    branch_id: context.branch_id ?? null,
    warehouse_id: context.warehouse_id ?? null,
    counter_id: context.counter_id ?? null,
  });
}

// Pair a mocked useSession value with the API authority normally installed by Providers.
export function bindAuthenticatedApiSession<Profile extends MockProfile>(state: {
  accessToken: string | null;
  profile: Profile | null;
}): { recovery: ApiSessionRecovery; dispose: () => void } {
  const initialToken = state.accessToken;
  const initialProfile = state.profile;
  if (!initialToken || !initialProfile) {
    throw new Error('An authenticated UI fixture requires an access token and profile.');
  }
  let snapshot: ApiSessionSnapshot = {
    accessToken: initialToken,
    authBoundary: crypto.randomUUID(),
    contextIdentity: profileContextIdentity(initialProfile),
    contextRevision: 0,
    revision: 1,
  };
  const acceptedTokens = new Set([initialToken]);
  const recovery: ApiSessionRecovery = {
    snapshot: () => snapshot,
    recognizesToken: (token) => acceptedTokens.has(token),
    acceptRefreshedToken: async (token) => {
      snapshot = { ...snapshot, accessToken: token, revision: snapshot.revision + 1 };
      acceptedTokens.add(token);
      state.accessToken = token;
      // Use the real transport for the fresh profile, without starting another rotation.
      const response = await apiRequest<Profile>('/api/v1/me', {
        accessToken: token,
        renewExpiredToken: false,
      });
      const contextIdentity = profileContextIdentity(response.data);
      if (contextIdentity !== snapshot.contextIdentity) {
        snapshot = {
          ...snapshot,
          contextIdentity,
          contextRevision: snapshot.contextRevision + 1,
        };
      }
      state.profile = response.data;
    },
    clear: () => {
      clearPendingCommands(snapshot.authBoundary);
      snapshot = {
        accessToken: null,
        authBoundary: crypto.randomUUID(),
        contextIdentity: 'unselected',
        contextRevision: 0,
        revision: snapshot.revision + 1,
      };
      acceptedTokens.clear();
      state.accessToken = null;
      state.profile = null;
    },
  };
  const unbind = bindApiSession(recovery);
  let disposed = false;
  return {
    recovery,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      unbind();
      recovery.clear();
      // Hoisted useSession mocks are shared by tests in a file; restore their starting values.
      state.accessToken = initialToken;
      state.profile = initialProfile;
    },
  };
}
