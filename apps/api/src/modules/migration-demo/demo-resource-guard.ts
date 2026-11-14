import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { AppError } from '../../common/contracts.js';

const exec = promisify(execFile);
const GiB = 1_073_741_824;
// Baseline 05:37Z; tambahan ruang C 4.127.875.072 byte teramati sesudah
// pembersihan pengguna 10:22Z. Tambahan itu tidak menambah anggaran proyek.
export const demoStorageBudget = {
  originalC: 23_016_873_984,
  originalD: 19_466_752_000,
  userRecoveryC: 4_127_875_072,
  maxGrowthC: 5 * GiB,
  // Keputusan owner 15 Oktober: LOCAL025_STORAGE_BUDGET_OWNER_DECISION_2026-10-15.md.
  maxGrowthD: 7 * GiB,
};
export interface DemoCapacity {
  ram: number;
  freeC: number;
  freeD: number;
}
export function capacityAllowsScan(value: DemoCapacity): boolean {
  return (
    Object.values(value).every(Number.isSafeInteger) &&
    value.ram >= 6 * GiB &&
    value.freeC >= 12 * GiB &&
    value.freeD >= 10 * GiB &&
    demoStorageBudget.originalC + demoStorageBudget.userRecoveryC - value.freeC <=
      demoStorageBudget.maxGrowthC &&
    demoStorageBudget.originalD - value.freeD <= demoStorageBudget.maxGrowthD
  );
}
export async function assertDemoScanCapacity(): Promise<void> {
  // Batas drive adalah kontrak host Windows ini; CI memakai fixture terpisah.
  if (process.platform !== 'win32') return;
  try {
    const result = await exec(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "$ErrorActionPreference='Stop'; $os=Get-CimInstance Win32_OperatingSystem; $c=Get-CimInstance Win32_LogicalDisk -Filter \"DeviceID='C:'\"; $d=Get-CimInstance Win32_LogicalDisk -Filter \"DeviceID='D:'\"; @{ram=[long]$os.FreePhysicalMemory*1024;freeC=[long]$c.FreeSpace;freeD=[long]$d.FreeSpace}|ConvertTo-Json -Compress",
      ],
      { timeout: 15_000, windowsHide: true, maxBuffer: 4096 },
    );
    if (!capacityAllowsScan(JSON.parse(result.stdout) as DemoCapacity)) throw new Error('capacity');
  } catch {
    throw new AppError(
      503,
      'DEPENDENCY_UNAVAILABLE',
      'Kapasitas host belum memenuhi batas demo atau belum dapat diverifikasi',
    );
  }
}
