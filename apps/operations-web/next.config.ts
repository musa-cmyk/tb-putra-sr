import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';
import { securityHeaderRoutes } from './security-headers';

const appDir = fileURLToPath(new URL('.', import.meta.url));
const repoRoot = path.resolve(appDir, '../..');

// DEMO-ONLINE-2 (Owner decision 2026-11-25): for the Vercel staging demo the API runs inside the
// app/api/v1 and app/health route handlers (OPERATIONS_API_AUTH_MODE=EMBEDDED). The API is loaded
// at runtime from its built workspace package, which the bundler does not follow, so its files and
// dependencies are traced here and shipped with those two routes. Other builds are unchanged.
async function embeddedApiFiles(): Promise<string[]> {
  if (process.env.OPERATIONS_API_AUTH_MODE !== 'EMBEDDED') return [];
  const require = createRequire(path.join(appDir, 'package.json'));
  const { nodeFileTrace } = require('next/dist/compiled/@vercel/nft') as {
    nodeFileTrace: (
      files: string[],
      options: { base: string },
    ) => Promise<{ fileList: Set<string> }>;
  };
  const { fileList } = await nodeFileTrace([path.join(appDir, 'embedded-api-trace.mjs')], {
    base: repoRoot,
  });
  // One glob per package directory (a glob per file is too large for the tracer).
  const packageDir =
    /^(.*?node_modules\/\.pnpm\/[^/]+\/node_modules\/(?:@[^/]+\/)?[^/]+)\/|^((?:apps|packages)\/[^/]+\/(?:dist|migrations))\//;
  const globs = new Set<string>();
  for (const file of fileList) {
    const match = packageDir.exec(file);
    const escaped = (value: string) =>
      path.relative(appDir, path.join(repoRoot, value)).replace(/[*?[\]{}()!+@]/g, '\\$&');
    globs.add(match ? `${escaped(match[1] ?? match[2]!)}/**` : escaped(file));
  }
  return [...globs];
}

export default async function config(): Promise<NextConfig> {
  const embedded = await embeddedApiFiles();
  return {
    poweredByHeader: false,
    headers: securityHeaderRoutes,
    transpilePackages: ['@tbpsr/ui'],
    serverExternalPackages: ['@tbpsr/api'],
    outputFileTracingRoot: repoRoot,
    ...(embedded.length
      ? { outputFileTracingIncludes: { '/api/v1/**': embedded, '/health/**': embedded } }
      : {}),
    typedRoutes: true,
    // Pemindaian privat dibatasi 90 detik di API; proxy harus memberi waktu
    // untuk startup dan pengiriman hasil tanpa memotong receipt yang sah.
    experimental: { cpus: 1, proxyTimeout: 120_000 },
  };
}
