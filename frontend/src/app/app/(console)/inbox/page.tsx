import { Suspense } from 'react';
import { InboxView } from '@/components/inbox/InboxView';

export default function Page() {
  // useSearchParams needs a Suspense boundary above it.
  return (
    <Suspense fallback={null}>
      <InboxView />
    </Suspense>
  );
}
