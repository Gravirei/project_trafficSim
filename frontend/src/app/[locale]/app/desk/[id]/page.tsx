import { Placeholder } from '@/components/layout/Placeholder';
import { RequireSession } from '@/components/auth/RequireSession';

export default function DeskPage() {
  return (
    <RequireSession>
      <Placeholder stage={3} titleKey="desk" />
    </RequireSession>
  );
}
