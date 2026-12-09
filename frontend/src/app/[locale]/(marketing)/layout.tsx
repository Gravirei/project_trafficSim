import { NextIntlClientProvider } from 'next-intl';
import { getMessages } from 'next-intl/server';
import { dmSans, pixelify } from '@/components/marketing/fonts';
import '../../marketing.css';

/**
 * The public site ships only the namespace its own components read. Console
 * navigation and authentication strings stay on the server.
 */
const PUBLIC_NAMESPACES = ['marketing'] as const;

export default async function MarketingLayout({ children }: { children: React.ReactNode }) {
  const all = await getMessages();
  const messages = Object.fromEntries(PUBLIC_NAMESPACES.map((ns) => [ns, all[ns]]));

  return (
    <NextIntlClientProvider messages={messages}>
      <div className={`gw-root ${pixelify.variable} ${dmSans.variable}`}>{children}</div>
    </NextIntlClientProvider>
  );
}
