import { Suspense } from 'react';
import { NetworkMap } from '@/components/map/NetworkMap';

export default function Page() {
  // useSearchParams needs a Suspense boundary above it.
  return (
    <Suspense fallback={null}>
      <NetworkMap />
    </Suspense>
  );
}
