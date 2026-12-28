'use client';

import { useQuery } from '@tanstack/react-query';
import { useSession } from '../providers';
import { apiRequest } from './api';

// CASH-NAME-01: names of the branches, counters and people an account may already read. Every
// account may read its own places (/me/contexts); the user list needs its existing permission.

export interface NamedPlace {
  id: string;
  name: string;
  branchId?: string | undefined;
}

const policy = { staleTime: 60_000, retry: false, refetchOnWindowFocus: false } as const;

function places(rows: unknown): NamedPlace[] {
  return Array.isArray(rows)
    ? rows.flatMap((row: { id?: unknown; name?: unknown; branch_id?: unknown } | null) =>
        typeof row?.id === 'string' && typeof row.name === 'string'
          ? [
              {
                id: row.id,
                name: row.name,
                ...(typeof row.branch_id === 'string' ? { branchId: row.branch_id } : {}),
              },
            ]
          : [],
      )
    : [];
}

export function usePlaceNames(
  enabled = true,
  { places: withPlaces = true, people: withPeople = true } = {},
) {
  const { accessToken, profile } = useSession();
  const companyId = profile?.session.context.company_id;
  const own = profile?.user;
  const scope = [companyId, own?.id, profile?.session?.id];
  const ready = enabled && Boolean(accessToken && companyId);
  const context = { accessToken: accessToken!, companyId: companyId! };
  const contexts = useQuery({
    queryKey: ['place-names', ...scope],
    enabled: ready && withPlaces,
    queryFn: async () => {
      const { data } = await apiRequest<{ branches?: unknown; counters?: unknown }>(
        '/api/v1/me/contexts',
        context,
      );
      return { branches: places(data?.branches), counters: places(data?.counters) };
    },
    ...policy,
  });
  const users = useQuery({
    queryKey: ['people-names', ...scope],
    enabled: ready && withPeople && Boolean(profile?.permissions.includes('admin.user.read')),
    queryFn: async () => {
      const { data } = await apiRequest<unknown>('/api/v1/users?limit=100', context);
      return Array.isArray(data)
        ? data.flatMap((row: { id?: unknown; username?: unknown } | null) =>
            typeof row?.id === 'string' && typeof row.username === 'string'
              ? [{ id: row.id, name: row.username }]
              : [],
          )
        : [];
    },
    ...policy,
  });
  const branches = contexts.data?.branches ?? [];
  const counters = contexts.data?.counters ?? [];
  const people: NamedPlace[] = [
    ...(own?.id && own.username ? [{ id: own.id, name: own.username }] : []),
    ...(users.data ?? []).filter((user) => user.id !== own?.id),
  ];
  const find = (rows: NamedPlace[]) => (id?: string | null) =>
    rows.find((row) => row.id === id)?.name;
  return {
    branches,
    counters,
    people,
    branch: find(branches),
    counter: find(counters),
    person: find(people),
  };
}
