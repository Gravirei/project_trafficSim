import en from '@/messages/en.json';

/**
 * The next-intl hooks the timing components use, backed by the English
 * messages. A key the files do not have comes back as its own path, which is
 * what the console would show, so a test that reads a real label fails when
 * the label is missing.
 */

type Messages = Record<string, unknown>;
type Params = Record<string, string | number>;

const table = en as Messages;

function lookup(key: string): string | undefined {
  const value = key
    .split('.')
    .reduce<unknown>((node, part) => (node as Messages | undefined)?.[part], table);
  return typeof value === 'string' ? value : undefined;
}

/** Fills the plain placeholders and the one plural form the console uses. */
function fill(raw: string, params: Params | undefined): string {
  if (!params) return raw;
  const plural = raw.replace(
    /\{(\w+), plural, one \{([^}]*)\} other \{([^}]*)\}\}/g,
    (whole, name: string, one: string, other: string) => {
      const count = Number(params[name]);
      if (!Number.isFinite(count)) return whole;
      return (count === 1 ? one : other).replace('#', String(count));
    }
  );
  return plural.replace(/\{(\w+)\}/g, (whole, name: string) =>
    params[name] === undefined ? whole : String(params[name])
  );
}

export function nextIntlMock() {
  return {
    useLocale: () => 'en',
    useTranslations: (namespace?: string) => {
      const path = (key: string) => (namespace ? `${namespace}.${key}` : key);
      const translate = (key: string, params?: Params): string =>
        fill(lookup(path(key)) ?? key, params);
      return Object.assign(translate, {
        has: (key: string) => lookup(path(key)) !== undefined,
        raw: (key: string) => lookup(path(key)) ?? key,
      });
    },
    useFormatter: () => ({
      number: (value: number, options?: Intl.NumberFormatOptions): string => {
        if (options?.style === 'percent') {
          const percent = value * 100;
          const text = `${Math.round(percent)}%`;
          return options.signDisplay === 'exceptZero' && percent > 0 ? `+${text}` : text;
        }
        if (options?.minimumFractionDigits !== undefined) {
          return value.toFixed(options.minimumFractionDigits);
        }
        return String(value);
      },
    }),
  };
}
