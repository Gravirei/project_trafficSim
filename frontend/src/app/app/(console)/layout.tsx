'use client';

import { ConsoleShell, type ConsoleRole } from '@/components/layout/ConsoleShell';
import { RequireSession } from '@/components/auth/RequireSession';
import { useSession } from '@/components/auth/SessionProvider';

export default function ConsoleLayout({ children }: { children: React.ReactNode }) {
  const { session } = useSession();
  const role: ConsoleRole = session?.user.role === 'MAINTAINER' ? 'maintainer' : 'admin';

  return (
    <RequireSession>
      <ConsoleShell role={role}>{children}</ConsoleShell>
    </RequireSession>
  );
}
