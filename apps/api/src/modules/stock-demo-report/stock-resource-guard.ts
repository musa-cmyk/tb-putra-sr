import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { AppError } from '../../common/contracts.js';
import { demoStorageBudget } from '../migration-demo/demo-resource-guard.js';
const exec = promisify(execFile),
  G = 1024 ** 3;
// Available sudah mengurangi API/PG/browser aktif: limit scanner 4 GiB + reserve 1 GiB.
// Profil ini hanya stok; guard impor existing tetap 6 GiB.
export async function assertStockScanCapacity() {
  if (process.platform !== 'win32') return;
  try {
    const r = await exec(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "$ErrorActionPreference='Stop';$o=Get-CimInstance Win32_OperatingSystem;$m=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory;$c=Get-CimInstance Win32_LogicalDisk -Filter \"DeviceID='C:'\";$d=Get-CimInstance Win32_LogicalDisk -Filter \"DeviceID='D:'\";@{ram=[long]$o.FreePhysicalMemory*1024;headroom=[long]$m.CommitLimit-[long]$m.CommittedBytes;freeC=[long]$c.FreeSpace;freeD=[long]$d.FreeSpace}|ConvertTo-Json -Compress",
      ],
      { windowsHide: true, timeout: 15000, maxBuffer: 4096 },
    );
    const v = JSON.parse(r.stdout) as Record<string, number>;
    if (
      !Object.values(v).every(Number.isSafeInteger) ||
      v.ram! < 5 * G ||
      v.headroom! < 5 * G ||
      v.freeC! < 12 * G ||
      v.freeD! < 10 * G ||
      demoStorageBudget.originalC + demoStorageBudget.userRecoveryC - v.freeC! >
        demoStorageBudget.maxGrowthC ||
      demoStorageBudget.originalD - v.freeD! > demoStorageBudget.maxGrowthD
    )
      throw Error('capacity');
  } catch {
    throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Kapasitas fase scanner stok belum sah');
  }
}
