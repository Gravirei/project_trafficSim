import type { Metadata, Viewport } from 'next';
import { notFound } from 'next/navigation';
import localFont from 'next/font/local';
import { hasLocale } from 'next-intl';
import { setRequestLocale } from 'next-intl/server';
import {
  AppearanceProvider,
  appearanceBootstrapScript,
} from '@/components/appearance/AppearanceProvider';
import { routing } from '@/i18n/routing';
import '../globals.css';

// Self-hosted: a build that reaches out to a font CDN cannot be reproduced and
// fails outright in a network-restricted build environment.
const inter = localFont({
  src: '../fonts/inter-latin.woff2',
  weight: '100 900',
  variable: '--font-inter',
  display: 'swap',
});

const jetbrainsMono = localFont({
  src: '../fonts/jetbrains-mono-latin.woff2',
  weight: '100 800',
  variable: '--font-jetbrains-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'GREENWAVE — Signal control for a city network',
  description:
    'GREENWAVE models the controllers behind every signal decision across a city network of real intersections, and gives operators the tools to run them.',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#05070b',
};

/**
 * No message provider here on purpose. Each route group installs its own with
 * only the namespaces it needs, so the public marketing page never ships the
 * console's navigation or authentication strings to anonymous visitors.
 */
export default async function LocaleLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();

  setRequestLocale(locale);

  return (
    <html
      lang={locale}
      suppressHydrationWarning
      className={`${inter.variable} ${jetbrainsMono.variable}`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: appearanceBootstrapScript }} />
      </head>
      <body>
        <AppearanceProvider>{children}</AppearanceProvider>
      </body>
    </html>
  );
}
