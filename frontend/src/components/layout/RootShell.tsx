'use client';

import { useEffect, ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { ViewProvider } from '@/hooks/useViewController';
import { ThemeProvider } from '@/hooks/useTheme';
import { AuthProvider } from '@/components/auth/AuthProvider';

export function RootShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();

  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (pathname.startsWith('/desk')) {
      document.body.dataset.view = 'control';
    } else if (pathname.startsWith('/map')) {
      document.body.dataset.view = 'map';
    } else if (
      pathname.startsWith('/dashboard') ||
      pathname.startsWith('/analytics') ||
      pathname.startsWith('/history')
    ) {
      // The analytics/history screens share the dashboard's shell styling.
      document.body.dataset.view = 'dashboard';
    } else {
      document.body.dataset.view = 'landing';
    }
  }, [pathname]);

  return (
    <ThemeProvider>
      <AuthProvider>
        <ViewProvider>{children}</ViewProvider>
      </AuthProvider>
    </ThemeProvider>
  );
}
