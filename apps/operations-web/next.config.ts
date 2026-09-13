import type { NextConfig } from 'next';

const config: NextConfig = {
  poweredByHeader: false,
  transpilePackages: ['@tbpsr/ui'],
  typedRoutes: true,
};

export default config;
