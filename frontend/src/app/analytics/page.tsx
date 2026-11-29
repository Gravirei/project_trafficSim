import { RequireAuth } from '@/components/auth/RequireAuth';
import { AnalyticsView } from '@/views/analytics/AnalyticsView';

export default function Page() {
  return (
    <RequireAuth>
      <AnalyticsView />
    </RequireAuth>
  );
}
