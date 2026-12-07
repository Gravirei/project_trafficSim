import { NextIntlClientProvider } from 'next-intl';
import { getMessages } from 'next-intl/server';

const CONSOLE_NAMESPACES = ['nav', 'auth', 'common', 'theme', 'locale', 'placeholder'] as const;

export default async function ConsoleRootLayout({ children }: { children: React.ReactNode }) {
  const all = await getMessages();
  const messages = Object.fromEntries(CONSOLE_NAMESPACES.map((ns) => [ns, all[ns]]));

  return <NextIntlClientProvider messages={messages}>{children}</NextIntlClientProvider>;
}
