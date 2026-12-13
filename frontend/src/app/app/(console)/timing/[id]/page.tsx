import { Suspense } from 'react';
import { TimingJunctionView } from '@/components/timing/TimingJunctionView';

export default async function TimingJunctionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <Suspense fallback={null}>
      <TimingJunctionView param={id} />
    </Suspense>
  );
}
