import type { JsonValue } from '@tbpsr/database';
import { z } from 'zod';
import type { OrganizationKind } from './organization-read.service.js';

const text = (max: number) =>
  z
    .string()
    .transform((v) => v.normalize('NFC').trim())
    .pipe(
      z
        .string()
        .min(1)
        .max(max)
        .refine((v) => !v.includes('\0')),
    );
const uuid = z
  .string()
  .uuid()
  .transform((v) => v.toLowerCase());
// Canonical address_json is an object, not a new address/region policy.
function boundedJson(depth: number): z.ZodType<JsonValue> {
  const scalar = z.union([
    z.null(),
    z.boolean(),
    z.number().finite(),
    z
      .string()
      .max(2000)
      .refine((v) => !v.includes('\0')),
  ]);
  if (depth === 0) return scalar;
  const child = boundedJson(depth - 1);
  return z.union([
    scalar,
    z.array(child).max(100),
    z.record(
      z
        .string()
        .max(160)
        .refine((v) => !v.includes('\0')),
      child,
    ),
  ]);
}
const address = z
  .record(
    z
      .string()
      .max(160)
      .refine((v) => !v.includes('\0')),
    boundedJson(5),
  )
  .refine((v) => Buffer.byteLength(JSON.stringify(v), 'utf8') <= 8192, 'Address is too large');
const common = { code: text(32), name: text(160) };
export const branchCreationSchema = z.object({ ...common, address_json: address }).strict();
export const warehouseCreationSchema = z
  .object({ ...common, branch_id: uuid, address_json: address, allow_sales_issue: z.boolean() })
  .strict();
export const counterCreationSchema = z
  .object({ ...common, name: text(96), branch_id: uuid, default_warehouse_id: uuid })
  .strict();
export function organizationCreationSchema(kind: OrganizationKind) {
  return kind === 'branch'
    ? branchCreationSchema
    : kind === 'warehouse'
      ? warehouseCreationSchema
      : counterCreationSchema;
}
export const creationRequestExtras = {
  supersedes_approval_request_id: uuid.nullable().optional().default(null),
};
export function organizationCreationRequestSchema(kind: OrganizationKind) {
  return organizationCreationSchema(kind).extend(creationRequestExtras).strict();
}
export function organizationProposalSchema(kind: OrganizationKind) {
  return organizationCreationSchema(kind).extend({ organization_id: uuid }).strict();
}
export const organizationQueuedSchema = z
  .object({
    approval_request_id: uuid,
    document_no: z.string().min(1).max(64),
    status: z.literal('PENDING'),
    version_no: z.literal(1),
    organization_id: uuid,
  })
  .strict();
export const organizationCreatedSchema = z
  .object({ id: uuid, code: text(32), name: text(160), version_no: z.literal(1) })
  .strict();
export type OrganizationCreationQueued = z.output<typeof organizationQueuedSchema>;
export const organizationTables = {
  branch: 'branches',
  warehouse: 'warehouses',
  counter: 'counters',
} as const;
export const organizationCreationSubject = (kind: OrganizationKind) => `admin.${kind}_creation`;
export const organizationCreationAction = (kind: OrganizationKind) => `admin.${kind}.create`;
export const organizationAnchorSchema = z
  .object({
    id: uuid,
    company_id: uuid,
    kind: z.enum(['branch', 'warehouse', 'counter']),
    code: text(32),
    branch_id: uuid.nullable(),
    default_warehouse_id: uuid.nullable(),
  })
  .strict();
export type OrganizationAnchor = z.output<typeof organizationAnchorSchema>;
export function reservationLockKey(anchor: OrganizationAnchor) {
  return `organization-create:${anchor.company_id}:${anchor.kind}:${anchor.kind === 'counter' ? anchor.branch_id : ''}:${anchor.code}`;
}
