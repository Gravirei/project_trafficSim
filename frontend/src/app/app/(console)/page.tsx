import { Suspense } from 'react';
import { DashboardView } from '@/components/dashboard/DashboardView';

export default function Page() {
  // useSearchParams needs a Suspense boundary above it.
  return (
    <Suspense fallback={null}>
      <DashboardView />
    </Suspense>
  );
}
