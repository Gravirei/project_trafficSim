import { getLocale, getMessages } from 'next-intl/server';
import { dmSans, pixelify } from '@/app/fonts';
import { ConsoleProviders } from '@/components/auth/ConsoleProviders';
import '../console.css';
import '@/components/agent/agent.css';
import '@/components/inbox/inbox.css';
import '@/components/desk/timing/timing.css';
import '@/components/timing/timingPlans.css';
import '@/components/admin/ai/aiControl.css';
import '@/components/admin/maintainers/maintainers.css';

/**
 * The console ships only the namespaces its own screens read, so the console's
 * strings never reach the public marketing page.
 */
const CONSOLE_NAMESPACES = [
  'nav',
  'auth',
  'dashboard',
  'admin',
  'desk',
  'timing',
  'junction',
  'map',
  'ai',
  'alerts',
  'analytics',
  'history',
  'experiments',
  'inbox',
  'agent',
  'aiControl',
  'maintainers',
  'server',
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
      <div className={`gw-console ${pixelify.variable} ${dmSans.variable}`}>{children}</div>
    </ConsoleProviders>
  );
}
