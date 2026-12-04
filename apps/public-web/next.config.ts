import type { NextConfig } from 'next';
import { securityHeaderRoutes } from './security-headers';

const reviewRun = process.env.TBPSR_PUBLIC_CATALOG_REVIEW_RUN;
if (
  reviewRun !== undefined &&
  (!/^catalog-\d{14}$/.test(reviewRun) || process.env.INTERNAL_API_BASE !== 'http://127.0.0.1:4312')
)
  throw new Error('INVALID_PUBLIC_CATALOG_REVIEW_CONFIGURATION');

const config: NextConfig = {
  poweredByHeader: false,
  headers: securityHeaderRoutes,
  experimental: { cpus: 1 },
  ...(reviewRun ? { distDir: `.local/catalog-review/${reviewRun}/next-cache` } : {}),
};
export default config;
