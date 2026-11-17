import { Controller, Get, Param, Query, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { success, type AuthenticatedRequest } from '../../common/contracts.js';
import type { ApprovalListQuery } from './approval-read.service.js';
import { ApprovalReadService } from './approval-read.service.js';

const approvalStatuses = [
  'PENDING',
  'IN_REVIEW',
  'APPROVED',
  'REJECTED',
  'RETURNED',
  'CANCELLED',
  'EXPIRED',
] as const;

const approvalStatus = z.enum(approvalStatuses);
const statusFilter = z
  .union([approvalStatus, z.array(approvalStatus).max(approvalStatuses.length)])
  .optional()
  .transform((value) => (value === undefined ? [] : Array.isArray(value) ? value : [value]));

const querySchema = z
  .object({
    visibility: z.enum(['ASSIGNED', 'REQUESTED_BY_ME', 'ALL_VISIBLE']).default('ASSIGNED'),
    status: statusFilter,
    subject_type: z.string().trim().min(1).max(48).optional(),
    action_code: z.string().trim().min(1).max(64).optional(),
    requested_by: z.string().uuid().optional(),
    requested_at_gte: z.iso.datetime({ offset: true }).optional(),
    requested_at_lte: z.iso.datetime({ offset: true }).optional(),
    requested_from: z.iso.datetime({ offset: true }).optional(),
    requested_to: z.iso.datetime({ offset: true }).optional(),
    cursor: z.string().min(1).max(512).optional(),
    page_size: z.coerce.number().int().min(1).max(100).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
    sort: z.enum(['requested_at', '-requested_at']).default('-requested_at'),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.page_size !== undefined &&
      value.limit !== undefined &&
      value.page_size !== value.limit
    ) {
      context.addIssue({
        code: 'custom',
        path: ['page_size'],
        message: 'page_size and limit must match when both are supplied',
      });
    }
    if (
      value.requested_at_gte &&
      value.requested_from &&
      value.requested_at_gte !== value.requested_from
    ) {
      context.addIssue({
        code: 'custom',
        path: ['requested_at_gte'],
        message: 'requested_at_gte and requested_from must match when both are supplied',
      });
    }
    if (
      value.requested_at_lte &&
      value.requested_to &&
      value.requested_at_lte !== value.requested_to
    ) {
      context.addIssue({
        code: 'custom',
        path: ['requested_at_lte'],
        message: 'requested_at_lte and requested_to must match when both are supplied',
      });
    }
    const from = value.requested_from ?? value.requested_at_gte;
    const to = value.requested_to ?? value.requested_at_lte;
    if (from && to && new Date(from) > new Date(to)) {
      context.addIssue({
        code: 'custom',
        path: ['requested_at_lte'],
        message: 'requested_at_lte must not be before requested_at_gte',
      });
    }
  });

function normalizedQuery(raw: unknown): ApprovalListQuery {
  const query = querySchema.parse(raw);
  const requestedAtGte = query.requested_from ?? query.requested_at_gte;
  const requestedAtLte = query.requested_to ?? query.requested_at_lte;
  return {
    visibility: query.visibility,
    statuses: [...new Set(query.status)],
    pageSize: query.limit ?? query.page_size ?? 25,
    sort: query.sort,
    ...(query.subject_type ? { subjectType: query.subject_type } : {}),
    ...(query.action_code ? { actionCode: query.action_code } : {}),
    ...(query.requested_by ? { requestedBy: query.requested_by } : {}),
    ...(requestedAtGte ? { requestedAtGte } : {}),
    ...(requestedAtLte ? { requestedAtLte } : {}),
    ...(query.cursor ? { cursor: query.cursor } : {}),
  };
}

function pageLinks(
  request: AuthenticatedRequest,
  nextCursor: string | null,
): Record<string, string | null> {
  const current = new URL(request.url, 'http://internal.invalid');
  const self = `${current.pathname}${current.search}`;
  if (!nextCursor) return { self, next: null };
  current.searchParams.set('cursor', nextCursor);
  return { self, next: `${current.pathname}${current.search}` };
}

@Controller('approval-requests')
@RequireCompanyContext({ allowBranchScope: true })
@RequirePermission('approval.request.read')
export class ApprovalReadController {
  constructor(private readonly service: ApprovalReadService) {}

  @Get()
  async list(@Req() request: AuthenticatedRequest, @Query() raw: unknown) {
    const result = await this.service.list(request.actor, normalizedQuery(raw));
    return success(
      request,
      result.items,
      { page_size: result.items.length, next_cursor: result.nextCursor },
      pageLinks(request, result.nextCursor),
    );
  }

  @Get(':approvalId')
  async detail(
    @Req() request: AuthenticatedRequest,
    @Param('approvalId') approvalId: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const result = await this.service.detail(request.actor, z.string().uuid().parse(approvalId));
    reply.header('ETag', `"v${result.versionNo}"`);
    return success(request, result.data);
  }
}
