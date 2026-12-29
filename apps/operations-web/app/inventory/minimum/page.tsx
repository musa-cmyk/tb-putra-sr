'use client';

import { Suspense } from 'react';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { StockMinimumContent } from './minimum-workspace';

export default function StockMinimumPage() {
  return (
    <Protected permission="inventory.balance.read">
      <AppHeader />
      <Suspense>
        <StockMinimumContent />
      </Suspense>
    </Protected>
  );
}
