import { Suspense } from 'react';
import { TimingPlansView } from '@/components/timing/TimingPlansView';

// useSearchParams needs a Suspense boundary above it.
export default function TimingPage() {
  return (
    <Suspense fallback={null}>
      <TimingPlansView />
    </Suspense>
  );
}
