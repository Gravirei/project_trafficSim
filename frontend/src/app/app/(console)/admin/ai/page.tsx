import { Suspense } from 'react';
import { AiControlView } from '@/components/admin/ai/AiControlView';

export default function Page() {
  // useSearchParams needs a Suspense boundary above it.
  return (
    <Suspense fallback={null}>
      <AiControlView />
    </Suspense>
  );
}
