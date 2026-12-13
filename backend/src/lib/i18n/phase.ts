import { text, type I18nText } from './text';

/**
 * What a phase is called, built from what it does rather than from the English
 * name stored with the junction.
 *
 * The console builds the same label from the same parts (`phaseLabel` in
 * `frontend/src/lib/junction/phaseLabel.ts`) and renders it in the reader's
 * language. What travels over the wire is the structure — the leg codes a
 * phase serves and the turns it gives — beside the message key. The English
 * label travels too, for the audit log, the CSV and the model, and for a row
 * written before the keys existed.
 */

type Locale = 'en' | 'ja' | 'zh' | 'ko';

/** A phase as the data has it: which approach each movement uses. */
export interface PhaseMoves {
  moves: ReadonlyArray<readonly [number, string]>;
}

/**
 * The words, keyed exactly as the console's own `junction` namespace, so the
 * test that reads the console's message files can hold the two together.
 */
const WORDS: Record<Locale, Record<string, string>> = {
  en: {
    'compass.N': 'N',
    'compass.NE': 'NE',
    'compass.E': 'E',
    'compass.SE': 'SE',
    'compass.S': 'S',
    'compass.SW': 'SW',
    'compass.W': 'W',
    'compass.NW': 'NW',
    'phase.label': '{legs} · {movement}',
    'phase.legJoin': ' · ',
    'phase.turnJoin': ' + ',
    'phase.movement.all': 'all movements',
    'phase.movement.throughLeft': 'through + left',
    'phase.movement.right': 'right turn',
    'phase.turn.T': 'through',
    'phase.turn.L': 'left',
    'phase.turn.R': 'right',
  },
  ja: {
    'compass.N': '北',
    'compass.NE': '北東',
    'compass.E': '東',
    'compass.SE': '南東',
    'compass.S': '南',
    'compass.SW': '南西',
    'compass.W': '西',
    'compass.NW': '北西',
    'phase.label': '{legs} · {movement}',
    'phase.legJoin': ' · ',
    'phase.turnJoin': '+',
    'phase.movement.all': '全方向',
    'phase.movement.throughLeft': '直進+左折',
    'phase.movement.right': '右折',
    'phase.turn.T': '直進',
    'phase.turn.L': '左折',
    'phase.turn.R': '右折',
  },
  zh: {
    'compass.N': '北',
    'compass.NE': '东北',
    'compass.E': '东',
    'compass.SE': '东南',
    'compass.S': '南',
    'compass.SW': '西南',
    'compass.W': '西',
    'compass.NW': '西北',
    'phase.label': '{legs} {movement}',
    'phase.legJoin': '·',
    'phase.turnJoin': '+',
    'phase.movement.all': '全部方向',
    'phase.movement.throughLeft': '直行+左转',
    'phase.movement.right': '右转',
    'phase.turn.T': '直行',
    'phase.turn.L': '左转',
    'phase.turn.R': '右转',
  },
  ko: {
    'compass.N': '북',
    'compass.NE': '북동',
    'compass.E': '동',
    'compass.SE': '남동',
    'compass.S': '남',
    'compass.SW': '남서',
    'compass.W': '서',
    'compass.NW': '북서',
    'phase.label': '{legs} · {movement}',
    'phase.legJoin': ' · ',
    'phase.turnJoin': '+',
    'phase.movement.all': '전 방향',
    'phase.movement.throughLeft': '직진+좌회전',
    'phase.movement.right': '우회전',
    'phase.turn.T': '직진',
    'phase.turn.L': '좌회전',
    'phase.turn.R': '우회전',
  },
};

const TURNS = ['T', 'L', 'R'] as const;
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

function localeOf(locale: string | undefined): Locale {
  return locale === 'ja' || locale === 'zh' || locale === 'ko' ? locale : 'en';
}

/** The approaches a phase serves, in leg order, as the codes the data stores. */
export function phaseLegs(phase: PhaseMoves, legNames: readonly string[]): string[] {
  const legs = [...new Set(phase.moves.map(([leg]) => leg))].sort((a, b) => a - b);
  return legs.map((leg) => legNames[leg] ?? String(leg + 1));
}

/** The turns a phase gives, in the order a label names them. */
export function phaseTurns(phase: PhaseMoves): string[] {
  if (phase.moves.some(([, move]) => move === '*')) return [...TURNS];
  const present = new Set(phase.moves.map(([, move]) => move));
  return TURNS.filter((turn) => present.has(turn));
}

/** The parts the console turns into a label, as they travel with a key. */
export function phaseParts(
  phase: PhaseMoves,
  legNames: readonly string[]
): { legs: string; turns: string } {
  return { legs: phaseLegs(phase, legNames).join(','), turns: phaseTurns(phase).join('') };
}

/** Every phase of a junction, as `legs:turns` pairs, for a message that lists them. */
export function phaseListParts(phases: readonly PhaseMoves[], legNames: readonly string[]): string {
  return phases
    .map((phase) => {
      const parts = phaseParts(phase, legNames);
      return `${parts.legs}:${parts.turns}`;
    })
    .join(';');
}

function compassLabel(code: string, words: Record<string, string>): string {
  const match = /^([A-Za-z]+)(\d*)$/.exec(code.trim());
  if (!match) return code;
  const letters = match[1].toUpperCase();
  if (!(COMPASS as readonly string[]).includes(letters)) return code;
  return `${words[`compass.${letters}`]}${match[2]}`;
}

/** A phase's name in one language, for text the model reads and for English. */
export function phaseLabel(
  phase: PhaseMoves,
  legNames: readonly string[],
  locale: string | undefined = 'en'
): string {
  const words = WORDS[localeOf(locale)];
  const legs = phaseLegs(phase, legNames)
    .map((code) => compassLabel(code, words))
    .join(words['phase.legJoin']);
  const turns = phaseTurns(phase);
  const movement =
    turns.length === 3
      ? words['phase.movement.all']
      : turns.length === 2 && turns[0] === 'T' && turns[1] === 'L'
        ? words['phase.movement.throughLeft']
        : turns.length === 1 && turns[0] === 'R'
          ? words['phase.movement.right']
          : turns.map((turn) => words[`phase.turn.${turn}`]).join(words['phase.turnJoin']);
  return words['phase.label'].replace('{legs}', legs).replace('{movement}', movement);
}

/** A phase on its own, as the console renders it and as English reads it. */
export function phaseText(phase: PhaseMoves, legNames: readonly string[]): I18nText {
  return text('server.phase.label', phaseLabel(phase, legNames), phaseParts(phase, legNames));
}

/** The words of every language, for the test that holds them to the console's. */
export const PHASE_WORDS = WORDS;
