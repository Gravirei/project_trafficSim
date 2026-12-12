import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import { getLocale, getTranslations } from 'next-intl/server';
import {
  AppearanceProvider,
  appearanceBootstrapScript,
} from '@/components/appearance/AppearanceProvider';
import './globals.css';

// Self-hosted: a build that reaches out to a font CDN cannot be reproduced and
// fails outright in a network-restricted build environment.
const jetbrainsMono = localFont({
  src: './fonts/jetbrains-mono-latin.woff2',
  weight: '100 800',
  variable: '--font-jetbrains-mono',
  display: 'swap',
});

/** The page title and description are read from the `meta` namespace, server side. */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('meta');
  return { title: t('title'), description: t('description') };
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#05070b',
};

/**
 * The locale is a cookie, not a path segment, so this layout never changes
 * identity when the language does: a switch re-renders the server components
 * with the new messages and leaves every client component — the session, the
 * map, the open conversation — exactly where it was.
 *
 * No message provider here on purpose. Each route group installs its own with
 * only the namespaces it needs, so the public marketing page never ships the
 * console's navigation or authentication strings to anonymous visitors.
 */
export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const locale = await getLocale();

  return (
    <html lang={locale} suppressHydrationWarning className={jetbrainsMono.variable}>
      <head>
        <script dangerouslySetInnerHTML={{ __html: appearanceBootstrapScript }} />
      </head>
      <body>
        <AppearanceProvider>{children}</AppearanceProvider>
      </body>
    </html>
  );
}
