'use client';
// Type-only source binding: no dependency build or stale dist declaration needed.
import type { components } from '@tbpsr/api-client/src/generated.js';
import { apiRequest } from '../../lib/api';

export type OrganizationRecord = components['schemas']['OrganizationDirectoryRecord'];
export type OrganizationNameResult = components['schemas']['OrganizationNameChangeRecord'];
export type OrganizationNameIntent = Readonly<
  components['schemas']['OrganizationNameEditRequest'] & { expected_version: number }
>;
export type OrganizationKind = 'branch' | 'warehouse' | 'counter';
export interface OrganizationContext {
  accessToken: string;
  companyId: string;
}
// ORG-PATH-01: these calls lacked the /api/v1 prefix, so the page never reached the API.
const resources = {
  branch: 'api/v1/branches',
  warehouse: 'api/v1/warehouses',
  counter: 'api/v1/counters',
} as const;
export async function listOrganization(
  context: OrganizationContext,
  kind: OrganizationKind,
  filters: { search: string; active: string; cursor?: string; branch_id?: string },
) {
  const query = new URLSearchParams({ page_size: '25' });
  if (filters.search) query.set('search', filters.search);
  if (filters.active) query.set('active', filters.active);
  if (filters.cursor) query.set('cursor', filters.cursor);
  if (filters.branch_id) query.set('branch_id', filters.branch_id);
  const result = await apiRequest<OrganizationRecord[]>(`/${resources[kind]}?${query}`, context);
  return {
    items: result.data,
    nextCursor: result.meta.next_cursor ?? null,
    dataAsOf: result.meta.data_as_of ?? null,
  };
}
export function getOrganization(context: OrganizationContext, kind: OrganizationKind, id: string) {
  return apiRequest<OrganizationRecord>(
    `/${resources[kind]}/${encodeURIComponent(id)}`,
    context,
  ).then((result) => result.data);
}

export function updateOrganizationName(
  context: OrganizationContext,
  kind: OrganizationKind,
  id: string,
  intent: OrganizationNameIntent,
) {
  return apiRequest<OrganizationNameResult>(`/${resources[kind]}/${encodeURIComponent(id)}`, {
    ...context,
    method: 'PATCH',
    body: intent,
    expectedVersion: intent.expected_version,
    idempotent: true,
  }).then((result) => result.data);
}
