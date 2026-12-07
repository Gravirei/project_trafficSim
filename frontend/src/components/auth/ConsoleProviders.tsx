'use client';

import { NextIntlClientProvider } from 'next-intl';
import type { AbstractIntlMessages } from 'next-intl';
import { SessionProvider } from '@/components/auth/SessionProvider';

/**
 * Both providers must be client components, but the message catalogue and the
 * locale are read on the server, so the locale layout passes them down. The
 * locale has to be explicit here: next-intl cannot infer it across a client
 * component boundary.
 */
export function ConsoleProviders({
  locale,
  messages,
  children,
}: {
  locale: string;
  messages: AbstractIntlMessages;
  children: React.ReactNode;
}) {
  return (
    <SessionProvider>
      <NextIntlClientProvider locale={locale} messages={messages}>
        {children}
      </NextIntlClientProvider>
    </SessionProvider>
  );
}
