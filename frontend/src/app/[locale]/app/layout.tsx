import { getLocale, getMessages } from 'next-intl/server';
import { ConsoleProviders } from '@/components/auth/ConsoleProviders';

/**
 * The console ships only the namespaces its own screens read, so the console's
 * strings never reach the public marketing page.
 */
const CONSOLE_NAMESPACES = [
  'nav',
  'auth',
  'admin',
  'desk',
  'map',
  'ai',
  'alerts',
  'analytics',
  'common',
  'theme',
  'locale',
  'placeholder',
] as const;

export default async function ConsoleRootLayout({ children }: { children: React.ReactNode }) {
  const [locale, all] = await Promise.all([getLocale(), getMessages()]);
  const messages = Object.fromEntries(CONSOLE_NAMESPACES.map((ns) => [ns, all[ns]]));

  return (
    <ConsoleProviders locale={locale} messages={messages}>
      {children}
    </ConsoleProviders>
  );
}
