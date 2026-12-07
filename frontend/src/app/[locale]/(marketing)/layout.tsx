import { NextIntlClientProvider } from 'next-intl';
import { getMessages } from 'next-intl/server';

/**
 * The public site ships only the namespaces its own components read. Console
 * navigation and authentication strings stay on the server.
 */
const PUBLIC_NAMESPACES = ['marketing', 'common', 'locale', 'theme'] as const;

export default async function MarketingLayout({ children }: { children: React.ReactNode }) {
  const all = await getMessages();
  const messages = Object.fromEntries(PUBLIC_NAMESPACES.map((ns) => [ns, all[ns]]));

  return <NextIntlClientProvider messages={messages}>{children}</NextIntlClientProvider>;
}
