import type { components } from '@tbpsr/api-client/src/generated.js';
import { apiRequest } from '../../lib/api';
export type EmployeeRecord = components['schemas']['EmployeeRecord'];
export type EmployeeBody = components['schemas']['EmployeeCreateRequest'];
export type EmployeeCreated = components['schemas']['EmployeeCreated'];
export type EmployeeMetadataBody = components['schemas']['EmployeeMetadataRequest'];
export type EmployeeMetadataIntent = Readonly<{
  key: string;
  body: Readonly<EmployeeMetadataBody & { expected_version: number }>;
}>;
export function updateEmployeeMetadata(
  context: { accessToken: string; companyId: string },
  id: string,
  intent: EmployeeMetadataIntent,
) {
  return apiRequest<EmployeeCreated>(`/api/v1/employees/${encodeURIComponent(id)}`, {
    ...context,
    method: 'PATCH',
    body: intent.body,
    expectedVersion: intent.body.expected_version,
    idempotent: true,
    idempotencyKey: intent.key,
  });
}
export type EmployeeIntent = Readonly<{ key: string; body: Readonly<EmployeeBody> }>;
export function createEmployee(
  context: { accessToken: string; companyId: string },
  intent: EmployeeIntent,
) {
  return apiRequest<EmployeeCreated>('/api/v1/employees', {
    ...context,
    method: 'POST',
    idempotent: true,
    idempotencyKey: intent.key,
    body: intent.body,
  });
}
