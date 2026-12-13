/**
 * What a phase is called, built from what it does rather than from the English
 * name stored with the junction.
 *
 * A phase serves approaches (leg indices) with turns. The reader's language
 * supplies the words for both, so the same phase reads "N · all movements",
 * "北 · 全方向" or "북 · 전 방향". The stored name stays in the database for the
 * audit log and for the model's context; it is never shown to a reader.
 */

/** The structure a label is built from: which approach each movement uses. */
export interface PhaseMoves {
  moves: ReadonlyArray<readonly [number, string]>;
}

/** A next-intl translator bound to the `junction` namespace. */
export type JunctionTranslate = (key: string, params?: Record<string, string | number>) => string;

/** The three turns, in the order a label names them. */
const TURNS: readonly string[] = ['T', 'L', 'R'];

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

/** One phrase for the turns a phase gives, or the list itself. */
export interface PhaseMovement {
  kind: 'all' | 'throughLeft' | 'right' | 'list';
  turns: string[];
}

/** The approaches a phase serves, in leg order and without repeats. */
export function legsOf(moves: PhaseMoves['moves']): number[] {
  return [...new Set(moves.map(([leg]) => leg))].sort((a, b) => a - b);
}

/** The turns a phase gives, in the order a label names them. */
export function turnsOf(moves: PhaseMoves['moves']): string[] {
  const present = new Set(moves.map(([, move]) => move));
  return TURNS.filter((turn) => present.has(turn));
}

function movementFromTurns(turns: readonly string[]): PhaseMovement {
  if (turns.length === 3) return { kind: 'all', turns: [...TURNS] };
  if (turns.length === 2 && turns[0] === 'T' && turns[1] === 'L') {
    return { kind: 'throughLeft', turns: [...turns] };
  }
  if (turns.length === 1 && turns[0] === 'R') return { kind: 'right', turns: [...turns] };
  return { kind: 'list', turns: [...turns] };
}

/**
 * Which phrase describes a phase's turns: every movement the approach has,
 * through and left together, a right turn on its own, or the turns joined.
 */
export function movementOf(moves: PhaseMoves['moves']): PhaseMovement {
  // `*` is the engine's "any movement", so such a phase serves them all.
  if (moves.some(([, move]) => move === '*')) return { kind: 'all', turns: [...TURNS] };
  return movementFromTurns(turnsOf(moves));
}

/** A leg's code in the reader's language: "NE" is 北東, and "E2" is 東2. */
export function compassLabel(code: string, t: JunctionTranslate): string {
  const match = /^([A-Za-z]+)(\d*)$/.exec(code.trim());
  if (!match) return code;
  const letters = match[1].toUpperCase();
  if (!(COMPASS as readonly string[]).includes(letters)) return code;
  return `${t(`compass.${letters}`)}${match[2]}`;
}

function labelFrom(legs: string[], movement: PhaseMovement, t: JunctionTranslate): string {
  const text =
    movement.kind === 'list'
      ? movement.turns.map((turn) => t(`phase.turn.${turn}`)).join(t('phase.turnJoin'))
      : t(`phase.movement.${movement.kind}`);
  return t('phase.label', { legs: legs.join(t('phase.legJoin')), movement: text });
}

/** A phase's name in the reader's language, from its moves and its leg codes. */
export function phaseLabel(
  phase: PhaseMoves,
  legNames: readonly string[],
  t: JunctionTranslate
): string {
  const legs = legsOf(phase.moves).map((leg) => compassLabel(legNames[leg] ?? '', t));
  return labelFrom(legs, movementOf(phase.moves), t);
}

/**
 * The same label from the parts the API sends beside a phase's message key:
 * `legs` as the leg codes it serves, `turns` as the turns it gives.
 */
export function phaseLabelFromParams(
  params: Record<string, string | number>,
  t: JunctionTranslate
): string {
  const legs = String(params.legs ?? '')
    .split(',')
    .filter(Boolean)
    .map((code) => compassLabel(code, t));
  const present = new Set(String(params.turns ?? '').split(''));
  const turns = TURNS.filter((turn) => present.has(turn));
  return labelFrom(legs, movementFromTurns(turns), t);
}
