import { describe, expect, it, vi } from 'vitest';

/**
 * The helper every component uses for text the API sends. The two fallbacks
 * matter as much as the happy path: an old row has no key, and a backfilled
 * row has a key but no parameters.
 */

const messages: Record<string, string> = {
  'server.alerts.longWait.title': 'Long wait at {code}',
  'server.coverage.backupOnly': 'Covered by the backup only: {names}',
};

const t = Object.assign(
  (key: string, params?: Record<string, string | number>): string => {
    const raw = messages[key];
    if (raw === undefined) throw new Error(`missing ${key}`);
    return raw.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? ''));
  },
  {
    has: (key: string) => messages[key] !== undefined,
    raw: (key: string) => messages[key],
  }
);

vi.mock('next-intl', () => ({ useTranslations: () => t }));

const { useServerText } = await import('./serverText');
// `useTranslations` is mocked as a plain function, so this is not a hook call.
const render = useServerText(); // eslint-disable-line react-hooks/rules-of-hooks

describe('text the API sent', () => {
  it('renders a key with its parameters', () => {
    expect(render({ key: 'server.alerts.longWait.title', params: { code: 'T04' } })).toBe(
      'Long wait at T04'
    );
  });

  it('passes a plain string through', () => {
    expect(render('Detector fault at T04')).toBe('Detector fault at T04');
  });

  it('falls back to the English text when the key is unknown', () => {
    expect(render({ key: 'server.alerts.removed', text: 'An old row' })).toBe('An old row');
  });

  it('falls back when a placeholder has no parameter', () => {
    expect(
      render({ key: 'server.coverage.backupOnly', params: {}, text: 'Covered by the backup only' })
    ).toBe('Covered by the backup only');
  });

  it('shows nothing for nothing', () => {
    expect(render(null)).toBe('');
    expect(render(undefined)).toBe('');
  });
});
