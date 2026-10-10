import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { AppError, success, type AuthenticatedRequest } from '../../common/contracts.js';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { CustomerMasterService } from './customer.service.js';
import { expected, response } from './customer.controller.js';
import {
  customerContactCreate,
  customerContactUpdate,
  customerAddressCreate,
  customerAddressUpdate,
  customerChildPage,
  customerDeactivate,
} from './customer.schemas.js';
const uuid = z.string().uuid();
@Controller('customer-contacts')
@RequireCompanyContext()
export class CustomerContactController {
  constructor(private readonly service: CustomerMasterService) {}
  @Get() @RequirePermission('master.customer_contact.read') async list(
    @Req() req: AuthenticatedRequest,
    @Query() query: unknown,
  ) {
    const input = customerChildPage.parse(query),
      result = await this.service.list(req.actor, 'customer_contact', input);
    return success(req, result.items, { page_size: input.page_size, next_cursor: result.next });
  }
  @Get(':id') @RequirePermission('master.customer_contact.read') async detail(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
  ) {
    return response(
      req,
      reply,
      await this.service.detail(req.actor, 'customer_contact', uuid.parse(id)),
    );
  }
  @Post() @RequirePermission('master.customer_contact.create') async create(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return response(
      req,
      reply,
      await this.service.saveChild(
        req.actor,
        'customer_contact',
        key,
        customerContactCreate.parse(body),
      ),
    );
  }
  @Patch(':id') @RequirePermission('master.customer_contact.update') async update(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const { expected_version, ...input } = customerContactUpdate.parse(body);
    return response(
      req,
      reply,
      await this.service.saveChild(
        req.actor,
        'customer_contact',
        key,
        input,
        uuid.parse(id),
        expected(req, expected_version),
      ),
    );
  }
  @Post(':id/deactivate')
  @HttpCode(200)
  @RequirePermission('master.customer_contact.deactivate')
  async deactivate(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = customerDeactivate.parse(body);
    return response(
      req,
      reply,
      await this.service.deactivate(
        req.actor,
        'customer_contact',
        key,
        uuid.parse(id),
        expected(req, input.expected_version),
        input,
      ),
    );
  }
}
@Controller('customer-addresses')
@RequireCompanyContext()
export class CustomerAddressController {
  constructor(private readonly service: CustomerMasterService) {}
  @Get() @RequirePermission('master.customer_address.read') async list(
    @Req() req: AuthenticatedRequest,
    @Query() query: unknown,
  ) {
    const input = customerChildPage.parse(query),
      result = await this.service.list(req.actor, 'customer_address', input);
    return success(req, result.items, { page_size: input.page_size, next_cursor: result.next });
  }
  @Get(':id') @RequirePermission('master.customer_address.read') async detail(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
  ) {
    return response(
      req,
      reply,
      await this.service.detail(req.actor, 'customer_address', uuid.parse(id)),
    );
  }
  @Post() @RequirePermission('master.customer_address.create') async create(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return response(
      req,
      reply,
      await this.service.saveChild(
        req.actor,
        'customer_address',
        key,
        customerAddressCreate.parse(body),
      ),
    );
  }
  @Patch(':id') @RequirePermission('master.customer_address.update') async update(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const { expected_version, ...input } = customerAddressUpdate.parse(body);
    return response(
      req,
      reply,
      await this.service.saveChild(
        req.actor,
        'customer_address',
        key,
        input,
        uuid.parse(id),
        expected(req, expected_version),
      ),
    );
  }
  @Post(':id/deactivate')
  @HttpCode(200)
  @RequirePermission('master.customer_address.deactivate')
  async deactivate(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = customerDeactivate.parse(body);
    return response(
      req,
      reply,
      await this.service.deactivate(
        req.actor,
        'customer_address',
        key,
        uuid.parse(id),
        expected(req, input.expected_version),
        input,
      ),
    );
  }
}
@Controller('customers/:customerId')
@RequireCompanyContext()
export class CustomerChildrenController {
  constructor(private readonly service: CustomerMasterService) {}
  @Get('contacts') @RequirePermission('master.customer_contact.read') async contacts(
    @Req() req: AuthenticatedRequest,
    @Param('customerId') parent: string,
    @Query() query: unknown,
  ) {
    const id = uuid.parse(parent),
      input = customerChildPage.parse(query);
    if (input.customer_id && input.customer_id !== id)
      throw AppError.validation(
        'customer_id',
        'PARENT_MISMATCH',
        'Customer parent must match route',
      );
    const result = await this.service.list(req.actor, 'customer_contact', {
      ...input,
      customer_id: id,
    });
    return success(req, result.items, { page_size: input.page_size, next_cursor: result.next });
  }
  @Post('contacts') @RequirePermission('master.customer_contact.create') async createcontacts(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('customerId') parent: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const id = uuid.parse(parent),
      input = customerContactCreate.omit({ customer_id: true }).strict().parse(body);
    return response(
      req,
      reply,
      await this.service.saveChild(
        req.actor,
        'customer_contact',
        key,
        { ...input, customer_id: id },
        undefined,
        undefined,
        id,
      ),
    );
  }
  @Get('addresses') @RequirePermission('master.customer_address.read') async addresses(
    @Req() req: AuthenticatedRequest,
    @Param('customerId') parent: string,
    @Query() query: unknown,
  ) {
    const id = uuid.parse(parent),
      input = customerChildPage.parse(query);
    if (input.customer_id && input.customer_id !== id)
      throw AppError.validation(
        'customer_id',
        'PARENT_MISMATCH',
        'Customer parent must match route',
      );
    const result = await this.service.list(req.actor, 'customer_address', {
      ...input,
      customer_id: id,
    });
    return success(req, result.items, { page_size: input.page_size, next_cursor: result.next });
  }
  @Post('addresses') @RequirePermission('master.customer_address.create') async createaddresses(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('customerId') parent: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const id = uuid.parse(parent),
      input = customerAddressCreate.omit({ customer_id: true }).strict().parse(body);
    return response(
      req,
      reply,
      await this.service.saveChild(
        req.actor,
        'customer_address',
        key,
        { ...input, customer_id: id },
        undefined,
        undefined,
        id,
      ),
    );
  }
}
