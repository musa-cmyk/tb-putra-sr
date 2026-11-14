import { assertDemoScanCapacity } from '../../src/modules/migration-demo/demo-resource-guard.js';

// Hanya harness: lepaskan objek sementara dan beri OS waktu mengembalikan RAM
// proses browser yang sudah ditutup. Guard produksi tidak diganti atau dilewati.
export async function prepareSalesScanPhase() {
  const deadline = Date.now() + 30000;
  for (;;) {
    global.gc?.();
    try {
      await assertDemoScanCapacity();
      return;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
      await new Promise((done) => setTimeout(done, 1000));
    }
  }
}
