'use client';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { StockReservationsContent } from '../inventory-workspaces';

export default function StockReservationsPage() {
  return (
    <Protected permission="inventory.reservation.read">
      <AppHeader />
      <StockReservationsContent />
    </Protected>
  );
}
