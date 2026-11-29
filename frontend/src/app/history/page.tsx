import { RequireAuth } from '@/components/auth/RequireAuth';
import { HistoryView } from '@/views/history/HistoryView';

export default function Page() {
  return (
    <RequireAuth>
      <HistoryView />
    </RequireAuth>
  );
}
