import { Injectable } from '@nestjs/common';
import { DemoFilesRuntime } from '../migration-demo/demo-files.runtime.js';
import { assertStockScanCapacity } from './stock-resource-guard.js';
@Injectable()
export class StockFilesRuntime extends DemoFilesRuntime {
  constructor() {
    super('STOCK');
  }
  protected override async assertScanCapacity() {
    await assertStockScanCapacity();
  }
}
