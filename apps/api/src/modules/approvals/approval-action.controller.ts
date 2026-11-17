import { Body, Controller, Headers, HttpCode, Param, Post, Req } from '@nestjs/common';
import { z } from 'zod';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { success, type AuthenticatedRequest } from '../../common/contracts.js';
import { ApprovalActionService } from './approval-action.service.js';

const actionSchema = z
  .object({
    action: z.enum(['APPROVE', 'REJECT', 'RETURN', 'CANCEL']),
    comment: z.string().nullable().optional(),
    expected_version: z.number().int().positive(),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      (value.action === 'REJECT' || value.action === 'RETURN') &&
      (!value.comment || value.comment.trim().length === 0)
    ) {
      context.addIssue({
        code: 'custom',
        path: ['comment'],
        message: `comment is required for ${value.action}`,
      });
    }
  });

@Controller('approval-requests')
@RequireCompanyContext({ allowBranchScope: true })
export class ApprovalActionController {
  constructor(private readonly service: ApprovalActionService) {}

  @Post(':approvalId/actions')
  @HttpCode(201)
  @RequirePermission('approval.action.create')
  async record(
    @Req() request: AuthenticatedRequest,
    @Param('approvalId') approvalId: string,
    @Headers('idempotency-key') idempotencyKey: string,
    @Body() body: unknown,
  ) {
    const input = actionSchema.parse(body);
    return success(
      request,
      await this.service.record(
        request.actor,
        z.string().uuid().parse(approvalId),
        idempotencyKey,
        {
          action: input.action,
          expectedVersion: input.expected_version,
          ...(input.comment === undefined ? {} : { comment: input.comment }),
        },
      ),
    );
  }
}
