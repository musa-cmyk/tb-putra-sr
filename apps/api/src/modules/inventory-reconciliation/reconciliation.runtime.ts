import { Injectable } from '@nestjs/common';
import { AppError } from '../../common/contracts.js';

@Injectable()
export class InventoryReconciliationRuntime {
  // No environment switch, timer, resume hook or application registration in this slice.
  assertEnabled(): void {
    throw new AppError(409, 'DEPENDENCY_UNAVAILABLE', 'Runtime rekonsiliasi belum diaktifkan');
  }
}

export interface PrivateCsvBinding {
  run_id: string;
  company_id: string;
  warehouse_id: string;
  source_hash: string;
  sha256: string;
  byte_size: number;
  media_type: 'text/csv';
}
export interface VerifiedPrivateCsv {
  bytes: Uint8Array;
  binding: PrivateCsvBinding;
  scan: {
    clean: boolean;
    signature_verified: boolean;
    scanned_at: string;
    definition_at: string;
  };
}
@Injectable()
export class PrivateReconciliationFiles {
  configured(): boolean {
    return false;
  }
  // Server-owned port: implementations must write once, keep objects private and
  // verify actual bytes + a fresh trusted scanner receipt on every access.
  // Neither an HTTP body nor saved metadata can implement this contract.
  async stageAndVerify(_binding: PrivateCsvBinding, _bytes: Uint8Array): Promise<void> {
    throw new AppError(
      409,
      'DEPENDENCY_UNAVAILABLE',
      'Penyimpanan dan pemindai privat belum tersedia',
    );
  }
  async readAndVerify(_binding: PrivateCsvBinding): Promise<VerifiedPrivateCsv> {
    throw new AppError(
      409,
      'DEPENDENCY_UNAVAILABLE',
      'Penyimpanan dan pemindai privat belum tersedia',
    );
  }
}
