import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

// Permission codes checked by endpoints (`@RequirePermission`) and services (`hasPermission`).
export const repositoryRoot = join(import.meta.dirname, '../../../..');
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : path.endsWith('.ts') ? [path] : [];
  });
}
export function usedPermissionCodes() {
  const codes = new Map<string, string>();
  const patterns = [
    /RequirePermission\(\s*'([a-z_]+(?:\.[a-z_]+)+)'/g,
    /hasPermission\(\s*[\w.]+\s*,\s*'([a-z_]+(?:\.[a-z_]+)+)'/g,
  ];
  for (const file of files(join(repositoryRoot, 'apps/api/src'))) {
    const text = readFileSync(file, 'utf8');
    for (const pattern of patterns)
      for (const match of text.matchAll(pattern))
        codes.set(match[1]!, file.slice(repositoryRoot.length + 1));
  }
  return codes;
}
