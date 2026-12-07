import { ConsoleShell } from '@/components/layout/ConsoleShell';

/**
 * Stage 1 renders the console as an administrator. Stage 2 replaces this with
 * the role resolved from the authenticated session.
 */
export default function ConsoleLayout({ children }: { children: React.ReactNode }) {
  return <ConsoleShell role="admin">{children}</ConsoleShell>;
}
