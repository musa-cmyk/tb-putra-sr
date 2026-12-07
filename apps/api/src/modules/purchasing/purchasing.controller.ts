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
import {
  parseExpectedVersion,
  success,
  type AuthenticatedRequest,
} from '../../common/contracts.js';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { SupplierService } from './supplier.service.js';
import { SkuReceiptPolicyService, receiptPolicySchema } from './sku-receipt-policy.service.js';
import { PurchaseOrderService } from './purchase-order.service.js';
import { GoodsReceiptService } from './goods-receipt.service.js';
import { SupplierInvoiceService } from './supplier-invoice.service.js';
import { SupplierPaymentService } from './supplier-payment.service.js';
import { PurchaseReturnService } from './purchase-return.service.js';
import { PurchasingReadService, purchasingListSchema } from './purchasing-read.service.js';
import {
  supplierSchema,
  supplierUpdateSchema,
  contactSchema,
  orderSchema,
  receiptSchema,
  reversalSchema,
  versionSchema,
  reasonSchema,
  sentSchema,
  invoiceSchema,
} from './purchasing.schemas.js';
const uuid = z.string().uuid();
function purchasingSuccess<T>(req: AuthenticatedRequest, reply: FastifyReply, data: T) {
  if (
    data !== null &&
    typeof data === 'object' &&
    'version_no' in data &&
    typeof data.version_no === 'number'
  )
    reply.header('ETag', `"v${data.version_no}"`);
  return success(req, data);
}

@Controller('master/suppliers')
@RequireCompanyContext({ allowBranchScope: true })
export class SupplierController {
  constructor(
    private readonly service: SupplierService,
    private readonly read: PurchasingReadService,
  ) {}
  @Get() @RequirePermission('master.supplier.read') async list(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Query() query: unknown,
  ) {
    return purchasingSuccess(
      req,
      reply,
      await this.read.list(req.actor, 'suppliers', purchasingListSchema.parse(query)),
    );
  }
  @Get(':id') @RequirePermission('master.supplier.read') async detail(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
  ) {
    return purchasingSuccess(req, reply, await this.service.detail(req.actor, uuid.parse(id)));
  }
  @Post() @RequirePermission('master.supplier.create') async create(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return purchasingSuccess(
      req,
      reply,
      await this.service.save(req.actor, key, supplierSchema.parse(body)),
    );
  }
  @Patch(':id') @RequirePermission('master.supplier.update') async update(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = supplierUpdateSchema.parse(body);
    const { expected_version, ...data } = input;
    return purchasingSuccess(
      req,
      reply,
      await this.service.save(
        req.actor,
        key,
        data,
        uuid.parse(id),
        parseExpectedVersion(req, expected_version),
      ),
    );
  }
  @Post(':id/deactivate') @RequirePermission('master.supplier.deactivate') async deactivate(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return purchasingSuccess(
      req,
      reply,
      await this.service.deactivate(
        req.actor,
        uuid.parse(id),
        key,
        parseExpectedVersion(req, versionSchema.parse(body).expected_version),
      ),
    );
  }
  @Post(':id/contacts') @RequirePermission('master.supplier_contact.create') async contact(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return purchasingSuccess(
      req,
      reply,
      await this.service.contact(req.actor, uuid.parse(id), key, contactSchema.parse(body)),
    );
  }
  @Get(':id/contacts') @RequirePermission('master.supplier_contact.read') async contacts(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Query() query: unknown,
  ) {
    return purchasingSuccess(
      req,
      reply,
      await this.service.contacts(
        req.actor,
        uuid.parse(id),
        purchasingListSchema.pick({ page_size: true, cursor: true }).parse(query),
      ),
    );
  }
  @Patch(':id/contacts/:contactId')
  @RequirePermission('master.supplier_contact.update')
  async updateContact(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Param('contactId') contactId: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const { expected_version, ...input } = contactSchema
      .extend({ expected_version: z.number().int().positive().optional() })
      .parse(body);
    return purchasingSuccess(
      req,
      reply,
      await this.service.contact(
        req.actor,
        uuid.parse(id),
        key,
        input,
        uuid.parse(contactId),
        parseExpectedVersion(req, expected_version),
      ),
    );
  }
  @Post(':id/contacts/:contactId/deactivate')
  @RequirePermission('master.supplier_contact.deactivate')
  async deactivateContact(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Param('contactId') contactId: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return purchasingSuccess(
      req,
      reply,
      await this.service.deactivateContact(
        req.actor,
        uuid.parse(id),
        uuid.parse(contactId),
        key,
        parseExpectedVersion(req, versionSchema.parse(body).expected_version),
      ),
    );
  }
}
@Controller('master/supplier-contacts')
@RequireCompanyContext({ allowBranchScope: true })
export class SupplierContactController {
  constructor(private readonly service: SupplierService) {}
  @Get() @RequirePermission('master.supplier_contact.read') async list(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Query() query: unknown,
  ) {
    return purchasingSuccess(
      req,
      reply,
      await this.service.contacts(
        req.actor,
        undefined,
        purchasingListSchema.pick({ page_size: true, cursor: true }).parse(query),
      ),
    );
  }
  @Get(':id') @RequirePermission('master.supplier_contact.read') async detail(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
  ) {
    return purchasingSuccess(
      req,
      reply,
      await this.service.contactDetail(req.actor, uuid.parse(id)),
    );
  }
  @Post() @RequirePermission('master.supplier_contact.create') async create(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const { supplier_id, ...input } = contactSchema.extend({ supplier_id: uuid }).parse(body);
    return purchasingSuccess(
      req,
      reply,
      await this.service.contact(req.actor, supplier_id, key, input),
    );
  }
  @Patch(':id') @RequirePermission('master.supplier_contact.update') async update(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const contactId = uuid.parse(id),
      { expected_version, ...input } = contactSchema
        .extend({ expected_version: z.number().int().positive().optional() })
        .parse(body);
    const owner = await this.service.contactOwner(
      req.actor,
      contactId,
      'master.supplier_contact.update',
    );
    return purchasingSuccess(
      req,
      reply,
      await this.service.contact(
        req.actor,
        owner,
        key,
        input,
        contactId,
        parseExpectedVersion(req, expected_version),
      ),
    );
  }
  @Post(':id/deactivate') @RequirePermission('master.supplier_contact.deactivate') async deactivate(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const contactId = uuid.parse(id),
      owner = await this.service.contactOwner(
        req.actor,
        contactId,
        'master.supplier_contact.deactivate',
      );
    return purchasingSuccess(
      req,
      reply,
      await this.service.deactivateContact(
        req.actor,
        owner,
        contactId,
        key,
        parseExpectedVersion(req, versionSchema.parse(body).expected_version),
      ),
    );
  }
}
@Controller('master/skus/:skuId/receipt-policies')
@RequireCompanyContext({ allowBranchScope: true })
export class SkuReceiptPolicyController {
  constructor(private readonly service: SkuReceiptPolicyService) {}
  @Get() @RequirePermission('master.sku_receipt_policy.read') async list(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('skuId') skuId: string,
  ) {
    return purchasingSuccess(req, reply, await this.service.list(req.actor, uuid.parse(skuId)));
  }
  @Post() @RequirePermission('master.sku_receipt_policy.create') async create(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('skuId') skuId: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return purchasingSuccess(
      req,
      reply,
      await this.service.save(req.actor, uuid.parse(skuId), key, receiptPolicySchema.parse(body)),
    );
  }
  @Patch(':id') @RequirePermission('master.sku_receipt_policy.update') async update(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('skuId') skuId: string,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const { expected_version, ...input } = receiptPolicySchema
      .extend({ expected_version: z.number().int().positive().optional() })
      .parse(body);
    return purchasingSuccess(
      req,
      reply,
      await this.service.save(
        req.actor,
        uuid.parse(skuId),
        key,
        input,
        uuid.parse(id),
        parseExpectedVersion(req, expected_version),
      ),
    );
  }
  @Post(':id/deactivate')
  @RequirePermission('master.sku_receipt_policy.deactivate')
  async deactivate(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('skuId') skuId: string,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return purchasingSuccess(
      req,
      reply,
      await this.service.deactivate(
        req.actor,
        uuid.parse(skuId),
        uuid.parse(id),
        key,
        parseExpectedVersion(req, versionSchema.parse(body).expected_version),
      ),
    );
  }
}
@Controller('purchase-orders')
@RequireCompanyContext({ allowBranchScope: true })
export class PurchaseOrderController {
  constructor(
    private readonly service: PurchaseOrderService,
    private readonly read: PurchasingReadService,
  ) {}
  @Get() @RequirePermission('purchase.order.read') async list(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Query() query: unknown,
  ) {
    return purchasingSuccess(
      req,
      reply,
      await this.read.list(req.actor, 'orders', purchasingListSchema.parse(query)),
    );
  }
  @Get(':id') @RequirePermission('purchase.order.read') async detail(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
  ) {
    return purchasingSuccess(req, reply, await this.service.detail(req.actor, uuid.parse(id)));
  }
  @Post() @RequirePermission('purchase.order.create') async create(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return purchasingSuccess(
      req,
      reply,
      await this.service.save(req.actor, key, orderSchema.parse(body)),
    );
  }
  @Patch(':id') @RequirePermission('purchase.order.update') async update(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const { expected_version, ...input } = orderSchema
      .extend({ expected_version: z.number().int().positive().optional() })
      .parse(body);
    return purchasingSuccess(
      req,
      reply,
      await this.service.save(
        req.actor,
        key,
        input,
        uuid.parse(id),
        parseExpectedVersion(req, expected_version),
      ),
    );
  }
  @Post(':id/submit') @RequirePermission('purchase.order.submit') async submit(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return purchasingSuccess(
      req,
      reply,
      await this.service.submit(
        req.actor,
        uuid.parse(id),
        key,
        parseExpectedVersion(req, versionSchema.parse(body).expected_version),
      ),
    );
  }
  @Post(':id/approve') @RequirePermission('purchase.order.approve') async approve(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = z
      .object({
        expected_version: z.number().int().positive().optional(),
        approval_expected_version: z.number().int().positive(),
      })
      .strict()
      .parse(body);
    return success(
      req,
      await this.service.approve(
        req.actor,
        uuid.parse(id),
        key,
        parseExpectedVersion(req, input.expected_version),
        input.approval_expected_version,
      ),
    );
  }
  @Post(':id/mark-sent') @RequirePermission('purchase.order.send') async sent(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = sentSchema.parse(body);
    return purchasingSuccess(
      req,
      reply,
      await this.service.markSent(
        req.actor,
        uuid.parse(id),
        key,
        parseExpectedVersion(req, input.expected_version),
        input.reference,
        input.note,
      ),
    );
  }
  @Post(':id/cancel') @RequirePermission('purchase.order.cancel') async cancel(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = reasonSchema.parse(body);
    return purchasingSuccess(
      req,
      reply,
      await this.service.cancel(
        req.actor,
        uuid.parse(id),
        key,
        parseExpectedVersion(req, input.expected_version),
        input.reason,
      ),
    );
  }
  @Post(':id/close') @RequirePermission('purchase.order.close') async close(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = reasonSchema.parse(body);
    return purchasingSuccess(
      req,
      reply,
      await this.service.close(
        req.actor,
        uuid.parse(id),
        key,
        parseExpectedVersion(req, input.expected_version),
        input.reason,
      ),
    );
  }
}
@Controller('goods-receipts')
@RequireCompanyContext({ allowBranchScope: true })
export class GoodsReceiptController {
  constructor(
    private readonly service: GoodsReceiptService,
    private readonly read: PurchasingReadService,
  ) {}
  @Get('options') @RequirePermission('purchase.receipt.read') async options(
    @Req() req: AuthenticatedRequest,
    @Query('warehouse_id') warehouseId: string,
  ) {
    return success(req, await this.read.options(req.actor, uuid.parse(warehouseId)));
  }
  @Get() @RequirePermission('purchase.receipt.read') async list(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Query() query: unknown,
  ) {
    return purchasingSuccess(
      req,
      reply,
      await this.read.list(req.actor, 'receipts', purchasingListSchema.parse(query)),
    );
  }
  @Get(':id') @RequirePermission('purchase.receipt.read') async detail(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
  ) {
    return purchasingSuccess(req, reply, await this.service.detail(req.actor, uuid.parse(id)));
  }
  @Post() @RequirePermission('purchase.receipt.create') async create(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return purchasingSuccess(
      req,
      reply,
      await this.service.create(req.actor, key, receiptSchema.parse(body)),
    );
  }
  @Post(':id/post') @HttpCode(200) @RequirePermission('purchase.receipt.post') async post(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return purchasingSuccess(
      req,
      reply,
      await this.service.post(
        req.actor,
        uuid.parse(id),
        key,
        parseExpectedVersion(req, versionSchema.parse(body).expected_version),
      ),
    );
  }
  @Post(':id/reverse') @RequirePermission('purchase.receipt.reverse') async reverse(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const { expected_version, ...input } = reversalSchema
      .extend({ expected_version: z.number().int().positive().optional() })
      .parse(body);
    return purchasingSuccess(
      req,
      reply,
      await this.service.requestReversal(
        req.actor,
        uuid.parse(id),
        key,
        parseExpectedVersion(req, expected_version),
        input,
      ),
    );
  }
}
@Controller('supplier-invoices')
@RequireCompanyContext({ allowBranchScope: true })
export class SupplierInvoiceController {
  constructor(
    private readonly service: SupplierInvoiceService,
    private readonly read: PurchasingReadService,
  ) {}
  @Get() @RequirePermission('payable.invoice.read') async list(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Query() query: unknown,
  ) {
    return purchasingSuccess(
      req,
      reply,
      await this.read.list(req.actor, 'invoices', purchasingListSchema.parse(query)),
    );
  }
  @Get(':id') @RequirePermission('payable.invoice.read') async detail(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
  ) {
    return purchasingSuccess(req, reply, await this.service.detail(req.actor, uuid.parse(id)));
  }
  @Post() @RequirePermission('payable.invoice.create') async create(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return purchasingSuccess(
      req,
      reply,
      await this.service.create(req.actor, key, invoiceSchema.parse(body)),
    );
  }
  @Post(':id/post') @HttpCode(200) @RequirePermission('payable.invoice.post') async post(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return purchasingSuccess(
      req,
      reply,
      await this.service.post(
        req.actor,
        uuid.parse(id),
        key,
        parseExpectedVersion(req, versionSchema.parse(body).expected_version),
      ),
    );
  }
}

// AP-02: supplier payments against posted supplier invoices, and the open payables list.
@Controller('supplier-payments')
@RequireCompanyContext({ allowBranchScope: true })
export class SupplierPaymentController {
  constructor(private readonly service: SupplierPaymentService) {}
  @Get(':id') @RequirePermission('payable.payment.read') async detail(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
  ) {
    reply.header('Cache-Control', 'no-store');
    return purchasingSuccess(req, reply, await this.service.detail(req.actor, id));
  }
  @Post() @HttpCode(201) @RequirePermission('payable.payment.create') async create(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    reply.header('Cache-Control', 'no-store');
    return purchasingSuccess(req, reply, await this.service.create(req.actor, key, body));
  }
  @Post(':id/post') @HttpCode(200) @RequirePermission('payable.payment.post') async post(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    reply.header('Cache-Control', 'no-store');
    return purchasingSuccess(
      req,
      reply,
      await this.service.post(
        req.actor,
        id,
        key,
        parseExpectedVersion(req, versionSchema.parse(body).expected_version),
      ),
    );
  }
}

@Controller('payables')
@RequireCompanyContext({ allowBranchScope: true })
export class PayablesController {
  constructor(private readonly service: SupplierPaymentService) {}
  @Get() @RequirePermission('payable.payment.read') async list(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Query() query: unknown,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.payables(req.actor, query));
  }
}

// AP-03: returns to the supplier from a posted goods receipt.
@Controller('purchase-returns')
@RequireCompanyContext({ allowBranchScope: true })
export class PurchaseReturnController {
  constructor(private readonly service: PurchaseReturnService) {}
  @Get() @RequirePermission('purchase.return.read') async list(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.list(req.actor));
  }
  @Get(':id') @RequirePermission('purchase.return.read') async detail(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
  ) {
    reply.header('Cache-Control', 'no-store');
    return purchasingSuccess(req, reply, await this.service.detail(req.actor, id));
  }
  @Post() @HttpCode(201) @RequirePermission('purchase.return.create') async create(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    reply.header('Cache-Control', 'no-store');
    return purchasingSuccess(req, reply, await this.service.create(req.actor, key, body));
  }
  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('purchase.return.create')
  async cancel(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    reply.header('Cache-Control', 'no-store');
    return purchasingSuccess(
      req,
      reply,
      await this.service.cancel(
        req.actor,
        id,
        key,
        parseExpectedVersion(req, versionSchema.parse(body).expected_version),
      ),
    );
  }

  @Post(':id/dispatch')
  @HttpCode(200)
  @RequirePermission('purchase.return.dispatch')
  async dispatch(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    reply.header('Cache-Control', 'no-store');
    return purchasingSuccess(
      req,
      reply,
      await this.service.dispatch(
        req.actor,
        id,
        key,
        parseExpectedVersion(req, versionSchema.parse(body).expected_version),
      ),
    );
  }
}
