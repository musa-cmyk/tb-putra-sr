import { execFileSync } from 'node:child_process';
import { bootstrap } from '../../dist/main.js';
import { DemoFilesRuntime } from '../../dist/modules/migration-demo/demo-files.runtime.js';

// Instrumentasi pengujian saja. Tidak mengubah argumen, guard atau hasil scan aplikasi.
const app = await bootstrap();
const files = app.get(DemoFilesRuntime);
const original = files.scan.bind(files);
const record = (phase) => {
  if (process.platform !== 'win32') return;
  const result = execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "$ErrorActionPreference='Stop'; $o=Get-CimInstance Win32_OperatingSystem; $c=Get-CimInstance Win32_LogicalDisk -Filter \"DeviceID='C:'\"; $d=Get-CimInstance Win32_LogicalDisk -Filter \"DeviceID='D:'\"; @{available=[long]$o.FreePhysicalMemory*1024;freeC=[long]$c.FreeSpace;freeD=[long]$d.FreeSpace}|ConvertTo-Json -Compress",
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 4096 },
  );
  process.send?.({
    type: 'scan-capacity',
    phase,
    at: new Date().toISOString(),
    ...JSON.parse(result),
  });
};
files.scan = async (...args) => {
  if (process.env.TBPSR_DEMO_FORBID_SCAN === 'true') {
    process.send?.({ type: 'scan-forbidden' });
    throw new Error('Scan baru dilarang pada replay pengujian');
  }
  record('tepat-sebelum-memanggil-scan-api');
  try {
    return await original(...args);
  } finally {
    record('sesudah-pemanggilan-scan-api');
  }
};
await app.listen(0, '127.0.0.1');
process.send?.({ port: app.getHttpAdapter().getInstance().server.address().port });
