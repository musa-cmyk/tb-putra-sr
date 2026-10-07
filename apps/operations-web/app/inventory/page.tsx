'use client';
import { AppHeader } from '../components/app-header';
import { Protected } from '../components/protected';
import { InventoryOverviewContent } from './inventory-workspaces';

export default function InventoryOverviewPage() {
  return (
    <Protected permission="inventory.balance.read">
      <AppHeader />
      <InventoryOverviewContent />
    </Protected>
  );
}
