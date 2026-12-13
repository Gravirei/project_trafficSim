import { describe, expect, it } from 'vitest';
import en from '@/messages/en.json';
import ja from '@/messages/ja.json';
import ko from '@/messages/ko.json';
import zh from '@/messages/zh.json';
import { phaseLabel, phaseLabelFromParams, type PhaseMoves } from './phaseLabel';

/**
 * A phase is named by what it serves, in the reader's language. These are the
 * phases of three real junctions: T01's four-phase cross, T14's four
 * single-approach phases and T07's three-leg junction.
 */

type Messages = Record<string, unknown>;

const LOCALES: Array<[string, Messages]> = [
  ['en', en as Messages],
  ['ja', ja as Messages],
  ['zh', zh as Messages],
  ['ko', ko as Messages],
];

/** A translator for the `junction` namespace, backed by the real messages. */
function translatorFor(messages: Messages) {
  const at = (key: string): unknown =>
    key
      .split('.')
      .reduce<unknown>((node, part) => (node as Messages | undefined)?.[part], messages);
  return (key: string, params?: Record<string, string | number>): string => {
    const raw = at(`junction.${key}`);
    if (typeof raw !== 'string') throw new Error(`missing junction.${key}`);
    return raw.replace(/\{(\w+)\}/g, (whole: string, name: string) =>
      params?.[name] === undefined ? whole : String(params[name])
    );
  };
}

const phase = (moves: Array<[number, string]>): PhaseMoves => ({ moves });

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

const T14 = {
  legNames: ['N', 'E', 'S', 'W'],
  phases: [
    phase([
      [0, 'T'],
      [0, 'L'],
      [0, 'R'],
    ]),
    phase([
      [1, 'T'],
      [1, 'L'],
      [1, 'R'],
    ]),
    phase([
      [2, 'T'],
      [2, 'L'],
      [2, 'R'],
    ]),
    phase([
      [3, 'T'],
      [3, 'L'],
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

const EXPECTED: Record<string, Record<string, string[]>> = {
  T01: {
    en: [
      'E · W · through + left',
      'E · W · right turn',
      'S · N · through + left',
      'S · N · right turn',
    ],
    ja: ['東 · 西 · 直進+左折', '東 · 西 · 右折', '南 · 北 · 直進+左折', '南 · 北 · 右折'],
    zh: ['东·西 直行+左转', '东·西 右转', '南·北 直行+左转', '南·北 右转'],
    ko: ['동 · 서 · 직진+좌회전', '동 · 서 · 우회전', '남 · 북 · 직진+좌회전', '남 · 북 · 우회전'],
  },
  T14: {
    en: ['N · all movements', 'E · all movements', 'S · all movements', 'W · all movements'],
    ja: ['北 · 全方向', '東 · 全方向', '南 · 全方向', '西 · 全方向'],
    zh: ['北 全部方向', '东 全部方向', '南 全部方向', '西 全部方向'],
    ko: ['북 · 전 방향', '동 · 전 방향', '남 · 전 방향', '서 · 전 방향'],
  },
  T07: {
    en: ['N · through + left', 'NE · through + right', 'SW · through'],
    ja: ['北 · 直進+左折', '北東 · 直進+右折', '南西 · 直進'],
    zh: ['北 直行+左转', '东北 直行+右转', '西南 直行'],
    ko: ['북 · 직진+좌회전', '북동 · 직진+우회전', '남서 · 직진'],
  },
};

const labelsOf = (
  junction: { legNames: string[]; phases: PhaseMoves[] },
  t: ReturnType<typeof translatorFor>
) => junction.phases.map((one) => phaseLabel(one, junction.legNames, t));

describe.each(LOCALES)('a phase name in %s', (locale, messages) => {
  const t = translatorFor(messages);

  it("names T01's four phases by what they serve", () => {
    expect(labelsOf(T01, t)).toEqual(EXPECTED.T01[locale]);
  });

  it("names T14's four phases, each serving every movement of one approach", () => {
    expect(labelsOf(T14, t)).toEqual(EXPECTED.T14[locale]);
  });

  it("names T07's three phases, including the turns that are only listed", () => {
    expect(labelsOf(T07, t)).toEqual(EXPECTED.T07[locale]);
  });
});

describe('what the label is built from', () => {
  const t = translatorFor(en as Messages);

  it('keeps the number of a leg that has one', () => {
    expect(
      phaseLabel(
        phase([
          [0, 'T'],
          [1, 'T'],
        ]),
        ['E2', 'W'],
        t
      )
    ).toBe('E2 · W · through');
  });

  it('leaves a leg code it has no word for as it is', () => {
    expect(phaseLabel(phase([[0, 'T']]), ['IN'], t)).toBe('IN · through');
  });

  it('reads the engine’s any-movement as every movement', () => {
    expect(phaseLabel(phase([[0, '*']]), ['N'], t)).toBe('N · all movements');
  });

  it('builds the same label from the parts the API sends', () => {
    expect(phaseLabelFromParams({ legs: 'N,SW', turns: 'TLR' }, t)).toBe(
      phaseLabel(
        phase([
          [0, 'T'],
          [0, 'L'],
          [0, 'R'],
          [1, 'T'],
          [1, 'L'],
          [1, 'R'],
        ]),
        ['N', 'SW'],
        t
      )
    );
  });
});

describe('no reader is shown the stored English name', () => {
  it.each(['ja', 'zh', 'ko'])('holds for every phase of the three junctions in %s', (locale) => {
    const messages = LOCALES.find(([name]) => name === locale)![1];
    const t = translatorFor(messages);
    for (const junction of [T01, T07, T14]) {
      for (const label of labelsOf(junction, t)) {
        expect(label).not.toMatch(/ALL MOVEMENTS|THROUGH/i);
      }
    }
  });
});
