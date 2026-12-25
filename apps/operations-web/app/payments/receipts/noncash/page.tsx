import { Suspense } from 'react';
import { NonCashPayment } from './noncash-payment';
export default function Page() {
  return (
    <Suspense>
      <NonCashPayment />
    </Suspense>
  );
}
