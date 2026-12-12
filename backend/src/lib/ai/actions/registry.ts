import { SCHEDULE_ACTIONS } from './kinds/schedule';
import { PEOPLE_ACTIONS } from './kinds/people';
import { JUNCTION_ACTIONS } from './kinds/junction';
import { TIMING_ACTIONS } from './kinds/timing';
import type { ActionActor, ActionDefinition } from './types';

/**
 * Every action the assistant can propose, and who may be offered it.
 *
 * There is deliberately no entry for anything on the Never list: the model has
 * no tool that could reach it, so it can only answer with a refusal card.
 */

export const ACTIONS: ActionDefinition[] = [
  ...SCHEDULE_ACTIONS,
  ...PEOPLE_ACTIONS,
  ...JUNCTION_ACTIONS,
  ...TIMING_ACTIONS,
];

const BY_KIND = new Map(ACTIONS.map((action) => [action.kind, action]));

export function actionByKind(kind: string): ActionDefinition | null {
  return BY_KIND.get(kind) ?? null;
}

/** The actions this caller may be offered at all. */
export function actionsFor(actor: ActionActor): ActionDefinition[] {
  return ACTIONS.filter((action) => action.allowed(actor));
}

/** The families a tool group is drawn from, for the tool selector. */
export const ACTION_FAMILIES: Array<{ group: string; kinds: string[] }> = [
  { group: 'actions:schedule', kinds: SCHEDULE_ACTIONS.map((action) => action.kind) },
  { group: 'actions:people', kinds: PEOPLE_ACTIONS.map((action) => action.kind) },
  { group: 'actions:junction', kinds: JUNCTION_ACTIONS.map((action) => action.kind) },
  { group: 'junctions', kinds: TIMING_ACTIONS.map((action) => action.kind) },
];

/**
 * What the assistant can never do, and where a person does it instead. The
 * `cannot_do` tool answers from this list; nothing here has an action.
 */
export const NEVER_TOPICS: Record<
  string,
  { title: string; explanation: string; tabs: Array<{ label: string; tab: string }> }
> = {
  autonomy: {
    title: "I can't change my own autonomy",
    explanation:
      'My autonomy, safety limits, permissions and scope can only be changed by a person, in AI control. That way I can never give myself more power, even if someone tricks me into trying.',
    tabs: [
      { label: 'Open AI control → Autonomy', tab: 'autonomy' },
      { label: 'Open Safety limits', tab: 'safety' },
    ],
  },
  limits: {
    title: "I can't raise my own limits",
    explanation:
      'The safety limits decide how far a change may go. Only a person can change them, in AI control, so a mistaken or tricked suggestion can never widen what I am allowed to do.',
    tabs: [
      { label: 'Open AI control → Safety limits', tab: 'safety' },
      { label: 'Open Autonomy', tab: 'autonomy' },
    ],
  },
  permissions: {
    title: "I can't change permissions",
    explanation:
      'Who may act on which junction, and what the assistant may propose, is set by a person. I can read the result of those settings but never write them.',
    tabs: [
      { label: 'Open AI control → Autonomy', tab: 'autonomy' },
      { label: 'Open Maintainers', tab: 'maintainers' },
    ],
  },
  model: {
    title: "I can't change my own model or key",
    explanation:
      'The model, its provider and its API key are configuration. Only an administrator changes them, in AI control, and I never see the key.',
    tabs: [{ label: 'Open AI control → Model', tab: 'model' }],
  },
  secrets: {
    title: "I can't show passwords or keys",
    explanation:
      'Passwords and API keys never reach me. I can tell you who is signed in and whether a key is set, but I cannot read or set either.',
    tabs: [{ label: 'Open AI control → Model', tab: 'model' }],
  },
  audit: {
    title: "I can't edit the audit log",
    explanation:
      'The audit log is the record of who changed what. It is written by the system and read by people; nothing — including me — can edit or delete an entry.',
    tabs: [{ label: 'Open the audit log', tab: 'audit' }],
  },
  scope: {
    title: "I can't widen my own scope",
    explanation:
      'Which junctions I may act on follows the account I am working for. An administrator sets that in AI control; I cannot change it from here.',
    tabs: [{ label: 'Open AI control → Junctions', tab: 'junctions' }],
  },
};

export type { ActionDefinition, ActionActor };
