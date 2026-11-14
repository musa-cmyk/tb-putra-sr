import { z } from 'zod';
import type { OrganizationKind } from './organization-read.service.js';
export const deactivationRequestSchema = z
  .object({
    comment: z
      .string()
      .transform((v) => v.normalize('NFC').trim())
      .pipe(
        z
          .string()
          .min(1)
          .max(2000)
          .refine((v) => !v.includes('\0')),
      ),
    expected_version: z.number().int().positive().max(2147483647).optional(),
    supersedes_approval_request_id: z
      .string()
      .uuid()
      .transform((v) => v.toLowerCase())
      .nullable()
      .optional()
      .default(null),
  })
  .strict();
export const deactivationProposalSchema = z
  .object({
    organization_id: z.string().uuid(),
    expected_version: z.number().int().positive().max(2147483647),
    comment: deactivationRequestSchema.shape.comment,
  })
  .strict();
export const deactivationRecordSchema = z
  .object({
    id: z.string().uuid(),
    code: z.string().min(1).max(32),
    name: z.string().min(1).max(160),
    version_no: z.number().int().positive().max(2147483647),
    active: z.boolean(),
    branch_id: z.string().uuid().nullable(),
    default_warehouse_id: z.string().uuid().nullable(),
    public_enabled: z.boolean().nullable(),
  })
  .strict();
export type DeactivationRecord = z.output<typeof deactivationRecordSchema>;
export const deactivationSubject = (kind: OrganizationKind) => `admin.${kind}_deactivation`;
export const deactivationAction = (kind: OrganizationKind) => `admin.${kind}.deactivate`;
