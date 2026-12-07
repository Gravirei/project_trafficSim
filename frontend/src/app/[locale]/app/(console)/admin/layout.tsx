'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useSession } from '@/components/auth/SessionProvider';

/**
 * The API refuses a maintainer on every /api/admin route, so the screens never
 * need to handle that case. This stops the request being made at all and sends
 * the operator back to the console instead of leaving them on a page that
 * failed to load.
 */
export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const { session } = useSession();
  const router = useRouter();
  const isAdmin = session?.user.role === 'ADMIN';

  useEffect(() => {
    if (session && !isAdmin) router.replace('/app');
  }, [session, isAdmin, router]);

  if (!isAdmin) return null;
  return <>{children}</>;
}
