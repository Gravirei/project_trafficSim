import fs from 'node:fs';
import path from 'node:path';
import { PHASE_WORDS, phaseLabel, phaseListParts, phaseParts } from '../src/lib/i18n/phase';

/**
 * What a phase is called, built from what it serves. The backend needs the
 * words for the English text it sends and for the label the model reads, and
 * the console has to build the same label from the same parts — so the two
 * tables are held together here.
 */

const MESSAGES = path.resolve(__dirname, '../../frontend/src/messages');

function at(source: unknown, key: string): unknown {
  return key
    .split('.')
    .reduce<unknown>(
      (node, part) =>
        typeof node === 'object' && node !== null
          ? (node as Record<string, unknown>)[part]
          : undefined,
      source
    );
}

const phase = (moves: Array<[number, string]>) => ({ moves });

const T01 = {
  legNames: ['E', 'S', 'W', 'N'],
  phases: [
    phase([
      [0, 'T'],
      [2, 'T'],
      [0, 'L'],
      [2, 'L'],
    ]),
    phase([
      [0, 'R'],
      [2, 'R'],
    ]),
    phase([
      [1, 'T'],
      [3, 'T'],
      [1, 'L'],
      [3, 'L'],
    ]),
    phase([
      [1, 'R'],
      [3, 'R'],
    ]),
  ],
};

const T07 = {
  legNames: ['N', 'NE', 'SW'],
  phases: [
    phase([
      [0, 'T'],
      [0, 'L'],
    ]),
    phase([
      [1, 'T'],
      [1, 'R'],
    ]),
    phase([[2, 'T']]),
  ],
};

describe('the words the backend builds a phase label from', () => {
  it.each(['en', 'ja', 'zh', 'ko'])('are the console’s own words in %s', (locale) => {
    const messages = JSON.parse(
      fs.readFileSync(path.join(MESSAGES, `${locale}.json`), 'utf8')
    ) as unknown;
    const words = PHASE_WORDS[locale as keyof typeof PHASE_WORDS];
    const drift = Object.entries(words).filter(
      ([key, value]) => at(messages, `junction.${key}`) !== value
    );
    expect(drift).toEqual([]);
  });
});

describe('a phase label', () => {
  it('names T01’s four phases by what they serve, in English', () => {
    expect(T01.phases.map((one) => phaseLabel(one, T01.legNames))).toEqual([
      'E · W · through + left',
      'E · W · right turn',
      'S · N · through + left',
      'S · N · right turn',
    ]);
  });

  it('names T07’s three phases in the reader’s language', () => {
    expect(T07.phases.map((one) => phaseLabel(one, T07.legNames, 'zh'))).toEqual([
      '北 直行+左转',
      '东北 直行+右转',
      '西南 直行',
    ]);
    expect(T07.phases.map((one) => phaseLabel(one, T07.legNames, 'ja'))).toEqual([
      '北 · 直進+左折',
      '北東 · 直進+右折',
      '南西 · 直進',
    ]);
  });

  it('keeps the number of a leg that has one', () => {
    expect(phaseLabel(phase([[0, 'T']]), ['E2'], 'ko')).toBe('동2 · 직진');
  });

  it('falls back to English for a language it has no words for', () => {
    expect(phaseLabel(T07.phases[2], T07.legNames, 'fr')).toBe('SW · through');
  });
});

describe('the parts that travel with a key', () => {
  it('are the leg codes and the turns, in order', () => {
    expect(phaseParts(T01.phases[0], T01.legNames)).toEqual({ legs: 'E,W', turns: 'TL' });
    expect(phaseParts(T07.phases[1], T07.legNames)).toEqual({ legs: 'NE', turns: 'TR' });
  });

  it('list every phase of a junction', () => {
    expect(phaseListParts(T07.phases, T07.legNames)).toBe('N:TL;NE:TR;SW:T');
  });
});
