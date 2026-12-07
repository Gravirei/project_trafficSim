'use client';

import { useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useSession } from './SessionProvider';

/**
 * Holds a route until the account is usable. Three gates in order: no session
 * sends the visitor to sign in, an account that still owes a password change
 * is held on that screen, and only a usable account reaches the route.
 *
 * `allow` lets the sign-in and change-password routes opt out of the gates
 * they exist to satisfy.
 */
export function RequireSession({
  allow,
  children,
}: {
  allow?: 'anonymous' | 'password-change-required';
  children: React.ReactNode;
}) {
  const { status } = useSession();
  const router = useRouter();
  const pathname = usePathname();

  const destination =
    status === 'anonymous' && allow !== 'anonymous'
      ? '/app/login'
      : status === 'password-change-required' && allow !== 'password-change-required'
        ? '/app/change-password'
        : status === 'ready' && allow
          ? '/app'
          : null;

  useEffect(() => {
    if (destination) router.replace(destination);
  }, [destination, router, pathname]);

  if (status === 'loading') return null;
  if (destination) return null;
  return <>{children}</>;
}
