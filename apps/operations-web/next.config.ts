import type { NextConfig } from 'next';

const config: NextConfig = {
  poweredByHeader: false,
  transpilePackages: ['@tbpsr/ui'],
  typedRoutes: true,
  // Pemindaian privat dibatasi 90 detik di API; proxy harus memberi waktu
  // untuk startup dan pengiriman hasil tanpa memotong receipt yang sah.
  experimental: { cpus: 1, proxyTimeout: 120_000 },
};

export default config;
