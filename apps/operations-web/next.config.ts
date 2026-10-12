import type { NextConfig } from 'next';

const config: NextConfig = {
  poweredByHeader: false,
  transpilePackages: ['@tbpsr/ui'],
  typedRoutes: true,
  experimental: { cpus: 1 },
};

export default config;
