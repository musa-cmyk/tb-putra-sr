'use client';

import { useParams } from 'next/navigation';
import { AppHeader } from '../../../../components/app-header';
import { Protected } from '../../../../components/protected';
import { StockTransferDetailContent } from '../transfer-detail-workspace';

export default function TransferWorkspacePage() {
  const params = useParams<{ transferId: string }>();
  return (
    <Protected permission="transfer.read">
      <AppHeader />
      <StockTransferDetailContent
        key={params.transferId}
        transferId={params.transferId}
        workspace="discrepancy"
      />
    </Protected>
  );
}
