import localFont from 'next/font/local';

/**
 * Marketing-only typefaces, self-hosted for the same reason Inter and JetBrains
 * Mono are: a build that reaches out to a font CDN cannot be reproduced and
 * fails outright in a network-restricted build environment.
 *
 * Both are Latin subsets. `ja`, `zh` and `ko` fall through to the system
 * stacks named in `--pixel` and `--sans` in marketing.css, which carry CJK
 * glyphs, so those locales never render tofu.
 */
export const pixelify = localFont({
  src: '../../app/fonts/pixelify-sans-latin.woff2',
  weight: '400 700',
  variable: '--font-pixel',
  display: 'swap',
});

export const dmSans = localFont({
  src: '../../app/fonts/dm-sans-latin.woff2',
  weight: '400 700',
  variable: '--font-display',
  display: 'swap',
});
