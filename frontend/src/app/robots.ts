import type { MetadataRoute } from 'next';

/**
 * The marketing site is public and indexable; the operator console is not.
 * This mirrors the routing split — there is no link from the public site into
 * the console, and crawlers are told to stay out of it as well.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: '*', allow: '/', disallow: '/app' },
  };
}
