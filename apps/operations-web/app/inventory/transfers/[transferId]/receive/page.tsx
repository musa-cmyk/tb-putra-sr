'use client';
import { useParams } from 'next/navigation';
import { AppHeader } from '../../../../components/app-header';
import { Protected } from '../../../../components/protected';
import { StockTransferDetailContent } from '../page';

export default function TransferReceivingPage() {
  const { transferId } = useParams<{ transferId: string }>();
  return (
    <Protected permission="transfer.read">
      <AppHeader />
      <StockTransferDetailContent key={transferId} transferId={transferId} receiveMode />
    </Protected>
  );
}
