import { describe, expect, it, vi } from 'vitest';

/**
 * The helper every component uses for text the API sends. The two fallbacks
 * matter as much as the happy path: an old row has no key, and a backfilled
 * row has a key but no parameters.
 */

const messages: Record<string, string> = {
  'server.alerts.longWait.title': 'Long wait at {code}',
  'server.coverage.backupOnly': 'Covered by the backup only: {names}',
  'server.controller.phaseLine': 'PHASE {phase} — {label} · GREEN {green}S',
  'server.cards.check.unknownPhase':
    'I could not tell which phase “{phase}” means. {code} has: {phases}.',
  'junction.phase.label': '{legs} · {movement}',
  'junction.phase.legJoin': ' · ',
  'junction.phase.turnJoin': ' + ',
  'junction.phase.movement.all': 'all movements',
  'junction.phase.movement.throughLeft': 'through + left',
  'junction.phase.movement.right': 'right turn',
  'junction.phase.turn.T': 'through',
  'junction.phase.turn.L': 'left',
  'junction.phase.turn.R': 'right',
  'junction.compass.N': 'N',
  'junction.compass.NE': 'NE',
  'junction.compass.E': 'E',
  'junction.compass.SE': 'SE',
  'junction.compass.S': 'S',
  'junction.compass.SW': 'SW',
  'junction.compass.W': 'W',
  'junction.compass.NW': 'NW',
};

const makeT = (namespace?: string) => {
  const path = (key: string): string => (namespace ? `${namespace}.${key}` : key);
  return Object.assign(
    (key: string, params?: Record<string, string | number>): string => {
      const raw = messages[path(key)];
      if (raw === undefined) throw new Error(`missing ${path(key)}`);
      return raw.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? ''));
    },
    {
      has: (key: string) => messages[path(key)] !== undefined,
      raw: (key: string) => messages[path(key)],
    }
  );
};

vi.mock('next-intl', () => ({
  useTranslations: (namespace?: string) => makeT(namespace),
  useLocale: () => 'en',
}));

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

describe('text that names a phase', () => {
  it('builds the label from the parts the message carries', () => {
    expect(
      render({
        key: 'server.controller.phaseLine',
        params: { phase: 1, green: 14, legs: 'NE', turns: 'T' },
        text: 'PHASE 1 — NE THROUGH · GREEN 14S',
      })
    ).toBe('PHASE 1 — NE · through · GREEN 14S');
  });

  it('names every movement the phase serves', () => {
    expect(
      render({
        key: 'server.controller.phaseLine',
        params: { phase: 2, green: 7, legs: 'E,W', turns: 'TLR' },
      })
    ).toBe('PHASE 2 — E · W · all movements · GREEN 7S');
  });

  it('lists the phases a junction has, each by what it serves', () => {
    expect(
      render({
        key: 'server.cards.check.unknownPhase',
        params: { phase: 'north', code: 'T07', phaseList: 'N:TL;NE:TR;SW:T' },
      })
    ).toBe(
      'I could not tell which phase “north” means. T07 has: N · through + left, NE · through + right, and SW · through.'
    );
  });

  it('still falls back to the English text when the parts are missing', () => {
    expect(
      render({
        key: 'server.controller.phaseLine',
        params: { phase: 1, green: 14 },
        text: 'PHASE 1 — NE THROUGH · GREEN 14S',
      })
    ).toBe('PHASE 1 — NE THROUGH · GREEN 14S');
  });
});
