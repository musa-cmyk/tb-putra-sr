import { Module } from '@nestjs/common';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { IdentityAccessModule } from '../identity-access/identity-access.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { DocumentNumberService } from './document-number.service.js';
import { GoodsReceiptApprovalAdapter } from './goods-receipt-approval.adapter.js';
import { GoodsReceiptService } from './goods-receipt.service.js';
import { PurchaseOrderApprovalAdapter } from './purchase-order-approval.adapter.js';
import { PurchaseOrderService } from './purchase-order.service.js';
import { PurchasingKernel } from './purchasing-kernel.service.js';
import { PurchasingReadService } from './purchasing-read.service.js';
import {
  GoodsReceiptController,
  PurchaseOrderController,
  SupplierController,
  SupplierContactController,
  SupplierInvoiceController,
  SupplierPaymentController,
  PayablesController,
  PurchaseReturnController,
  SkuReceiptPolicyController,
} from './purchasing.controller.js';
import { PurchaseReturnService } from './purchase-return.service.js';
import { PurchaseReturnApprovalAdapter } from './purchase-return-approval.adapter.js';
import { SupplierPaymentService } from './supplier-payment.service.js';
import { SkuReceiptPolicyService } from './sku-receipt-policy.service.js';
import { SupplierInvoiceService, PurchaseReturnPhysicalPort } from './supplier-invoice.service.js';
import { SupplierService } from './supplier.service.js';
import { SupplierInvoiceApprovalAdapter } from './supplier-invoice-approval.adapter.js';
@Module({
  imports: [ApprovalsModule, ControlPlaneModule, IdentityAccessModule, InventoryModule],
  controllers: [
    SupplierController,
    SupplierContactController,
    PurchaseOrderController,
    GoodsReceiptController,
    SupplierInvoiceController,
    SupplierPaymentController,
    PayablesController,
    PurchaseReturnController,
    SkuReceiptPolicyController,
  ],
  providers: [
    PurchasingKernel,
    PurchasingReadService,
    DocumentNumberService,
    SupplierService,
    SkuReceiptPolicyService,
    PurchaseOrderService,
    GoodsReceiptService,
    SupplierInvoiceService,
    SupplierPaymentService,
    PurchaseReturnService,
    PurchaseReturnPhysicalPort,
    PurchaseOrderApprovalAdapter,
    GoodsReceiptApprovalAdapter,
    SupplierInvoiceApprovalAdapter,
    PurchaseReturnApprovalAdapter,
  ],
  // IMP-06: the legacy import writes suppliers and opening supplier invoices through these.
  exports: [
    PurchaseOrderService,
    GoodsReceiptService,
    PurchaseReturnPhysicalPort,
    SupplierService,
    SupplierInvoiceService,
  ],
})
export class PurchasingModule {}
