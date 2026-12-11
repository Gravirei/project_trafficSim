import { Suspense } from 'react';
import { MaintainersView } from '@/components/admin/MaintainersView';

export default function Page() {
  // useSearchParams needs a Suspense boundary above it.
  return (
    <Suspense fallback={null}>
      <MaintainersView />
    </Suspense>
  );
}
