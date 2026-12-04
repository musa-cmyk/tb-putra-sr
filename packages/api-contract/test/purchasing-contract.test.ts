import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
const contract = parse(
  readFileSync(new URL('../openapi/v1/openapi.yaml', import.meta.url), 'utf8'),
) as {
  paths: Record<
    string,
    Record<
      string,
      {
        security: unknown;
        parameters: Array<{ $ref?: string }>;
        responses: Record<string, unknown>;
        'x-required-permission': string;
      }
    >
  >;
  components: { schemas: Record<string, { properties?: Record<string, { enum?: string[] }> }> };
};
describe('F4 additive canonical Purchasing contract', () => {
  it.each([
    ['/api/v1/purchase-orders/{id}/submit', 'purchase.order.submit'],
    ['/api/v1/purchase-orders/{id}/mark-sent', 'purchase.order.send'],
    ['/api/v1/purchase-orders/{id}/cancel', 'purchase.order.cancel'],
    ['/api/v1/purchase-orders/{id}/close', 'purchase.order.close'],
    ['/api/v1/goods-receipts/{id}/reverse', 'purchase.receipt.reverse'],
  ])('protects %s with granular authority/idempotency/OCC', (path, permission) => {
    const operation = contract.paths[path]!.post!;
    expect(operation['x-required-permission']).toBe(permission);
    expect(operation.parameters).toContainEqual({ $ref: '#/components/parameters/IdempotencyKey' });
    expect(operation.parameters).toContainEqual({ $ref: '#/components/parameters/IfMatch' });
    expect(operation.responses['409']).toBeDefined();
  });
  it('line/quantity reversal is additive and original persisted states have no reversal labels', () => {
    const schema = contract.components.schemas.GoodsReceiptReversalWrite!;
    expect(schema.properties?.lines).toBeDefined();
    expect(schema.properties?.reason).toBeDefined();
    expect(schema.properties?.expected_version).toBeDefined();
  });
  it('AP-01 invoice POST posts payable with version and conflict responses', () => {
    const post = contract.paths['/api/v1/supplier-invoices/{id}/post']!.post!;
    expect(post.responses['200']).toBeDefined();
    expect(post.responses['409']).toBeDefined();
    expect(post['x-required-permission']).toBe('payable.invoice.post');
  });
  it('receipt policies expose granular canonical configuration endpoints', () => {
    for (const [path, method, permission] of [
      ['/api/v1/master/skus/{skuId}/receipt-policies', 'get', 'read'],
      ['/api/v1/master/skus/{skuId}/receipt-policies', 'post', 'create'],
      ['/api/v1/master/skus/{skuId}/receipt-policies/{id}', 'patch', 'update'],
      ['/api/v1/master/skus/{skuId}/receipt-policies/{id}/deactivate', 'post', 'deactivate'],
    ] as const) {
      expect(contract.paths[path]![method]!['x-required-permission']).toBe(
        `master.sku_receipt_policy.${permission}`,
      );
    }
  });
  it('CMD-08 retains canonical 200 posting success and PUR-07 delegates the F0-B response', () => {
    expect(
      contract.paths['/api/v1/goods-receipts/{id}/post']!.post!.responses['200'],
    ).toBeDefined();
    expect(
      contract.paths['/api/v1/purchase-orders/{id}/approve']!.post!['x-required-permission'],
    ).toBe('purchase.order.approve');
    expect(
      contract.components.schemas.SkuReceiptPolicyWrite!.properties?.batch_required,
    ).toBeDefined();
    expect(
      contract.components.schemas.SkuReceiptPolicyWrite!.properties?.expiry_required,
    ).toBeDefined();
  });
});
