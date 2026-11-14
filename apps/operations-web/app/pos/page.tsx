import { OperationsPosWorkspace } from './operations-pos-workspace';
import { Suspense } from 'react';

export default function Page() {
  return (
    <Suspense fallback={<p>Memuat konteks kasir...</p>}>
      <OperationsPosWorkspace />
    </Suspense>
  );
}
