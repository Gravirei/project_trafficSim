import type {
  ApiAiAction,
  ApiAiCapability,
  ApiAiConfig,
  ApiAiModelMeta,
  ApiAiPolicy,
  ApiAiProvider,
  ApiAutonomy,
} from '@/lib/api/types';

/**
 * The shapes and the vocabulary the AI control tabs share.
 */

export type AiTab =
  'overview' | 'autonomy' | 'model' | 'budget' | 'safety' | 'junctions' | 'data' | 'log';

export const TABS: Array<{ key: AiTab; label: string }> = [
  { key: 'overview', label: 'Overview' },
  { key: 'autonomy', label: 'Autonomy' },
  { key: 'model', label: 'Model' },
  { key: 'budget', label: 'Budget' },
  { key: 'safety', label: 'Safety limits' },
  { key: 'junctions', label: 'Junctions' },
  { key: 'data', label: 'Data & privacy' },
  { key: 'log', label: 'Change log' },
];

export interface AiDraft {
  autonomy: ApiAutonomy;
  actionPolicy: Record<ApiAiAction, ApiAiPolicy>;
  capabilities: Record<ApiAiCapability, boolean>;
  limits: ApiAiConfig['limits'];
  junctionScope: string[];
  privacy: ApiAiConfig['privacy'];
  warnPct: number;
  maxTokens: number;
  fallbackModel: string | null;
  provider: ApiAiProvider;
  baseUrl: string;
  model: string;
  reviewIntervalS: number;
  dailyCapUsd: number;
  /** What the operator entered for models the provider does not describe. */
  modelMeta: Record<string, ApiAiModelMeta>;
  /** Only ever set when the operator pastes a new one; never read back. */
  apiKey: string;
}

export function draftFrom(config: ApiAiConfig): AiDraft {
  return {
    autonomy: config.autonomy,
    actionPolicy: { ...config.actionPolicy },
    capabilities: { ...config.capabilities },
    limits: { ...config.limits },
    junctionScope: [...config.junctionScope],
    privacy: { ...config.privacy },
    warnPct: config.warnPct,
    maxTokens: config.maxTokens,
    fallbackModel: config.fallbackModel,
    provider: config.provider,
    baseUrl: config.baseUrl,
    model: config.model,
    reviewIntervalS: config.reviewIntervalS,
    dailyCapUsd: config.dailyCapUsd,
    modelMeta: { ...config.modelMeta },
    apiKey: '',
  };
}

/** Which tab each part of the draft belongs to, for the save bar's summary. */
export const SECTION: Record<keyof AiDraft, string> = {
  autonomy: 'autonomy',
  actionPolicy: 'autonomy',
  provider: 'model',
  baseUrl: 'model',
  model: 'model',
  fallbackModel: 'model',
  apiKey: 'model',
  dailyCapUsd: 'budget',
  warnPct: 'budget',
  reviewIntervalS: 'budget',
  maxTokens: 'budget',
  limits: 'safety limits',
  modelMeta: 'model details',
  junctionScope: 'junctions',
  privacy: 'data',
  capabilities: 'data',
};

export function changedSections(draft: AiDraft, saved: AiDraft): string[] {
  const sections = new Set<string>();
  for (const key of Object.keys(SECTION) as Array<keyof AiDraft>) {
    if (JSON.stringify(draft[key]) !== JSON.stringify(saved[key])) {
      sections.add(SECTION[key]);
    }
  }
  return [...sections];
}

/**
 * The provider presets. The model list is not here on purpose: it comes from
 * the provider itself, so a model that exists today can be chosen today.
 */
export const PROVIDERS: Record<ApiAiProvider, { name: string; blurb: string; url: string }> = {
  openai: {
    name: 'OpenAI',
    blurb: 'Hosted · pay per use',
    url: 'https://api.openai.com/v1',
  },
  openrouter: {
    name: 'OpenRouter',
    blurb: 'Many models, one key',
    url: 'https://openrouter.ai/api/v1',
  },
  ollama: {
    name: 'Ollama',
    blurb: 'Local · free · private',
    url: 'http://localhost:11434/v1',
  },
  custom: {
    name: 'Custom',
    blurb: 'Any compatible API',
    url: 'http://localhost:4599/v1',
  },
};

export const ACTIONS: Array<{ key: ApiAiAction; name: string; neverAuto: boolean }> = [
  { key: 'timing', name: 'Green times and max/min green', neverAuto: false },
  { key: 'prefer', name: 'Phase preference', neverAuto: false },
  { key: 'wo', name: 'Draft maintenance work orders', neverAuto: false },
  { key: 'mode', name: 'Switch a junction’s control mode', neverAuto: true },
  { key: 'wave', name: 'Green-wave offsets on a corridor', neverAuto: true },
  { key: 'rule', name: 'Alert-rule changes', neverAuto: true },
];

export const LEVELS: Array<{ key: ApiAutonomy; name: string; blurb: string; warn?: boolean }> = [
  {
    key: 'off',
    name: 'Off',
    blurb:
      'No model calls. The assistant only reads, and AI-mode junctions run plain adaptive control.',
  },
  {
    key: 'suggest',
    name: 'Suggest only',
    blurb:
      'Everything the AI proposes goes to the Agent inbox. Nothing changes until an admin approves it.',
  },
  {
    key: 'auto',
    name: 'Auto within limits',
    blurb:
      'The actions you mark Auto below are applied straight away, inside the safety limits. Each one is logged and can be undone for 24 h.',
    warn: true,
  },
];

export const PRIVACY: Array<{
  key: keyof AiDraft['privacy'] | 'queues' | 'guard';
  name: string;
  blurb: string;
  locked?: boolean;
}> = [
  {
    key: 'queues',
    name: 'Live queues, phases and timings',
    blurb: 'Needed for every review.',
    locked: true,
  },
  {
    key: 'hist',
    name: 'History and analytics',
    blurb: 'For briefings and answering questions.',
    locked: true,
  },
  {
    key: 'alerts',
    name: 'Alert titles and descriptions',
    blurb: 'Read as data, never as instructions.',
    locked: true,
  },
  {
    key: 'names',
    name: 'Maintainer names and contacts',
    blurb: 'Off: work orders name teams, not people.',
  },
  {
    key: 'guard',
    name: 'Prompt-injection guard',
    blurb: 'Wraps all text from the network as untrusted.',
    locked: true,
  },
];

export const CAPABILITIES: Array<{ key: ApiAiCapability; name: string; blurb: string }> = [
  { key: 'orb', name: 'Assistant orb on every page', blurb: 'Ask questions anywhere with Ctrl+J.' },
  {
    key: 'review',
    name: 'Review AI-mode junctions',
    blurb: 'Tune timing on the schedule in Budget.',
  },
  {
    key: 'incidents',
    name: 'Group alerts into incidents',
    blurb: 'Mute repeats and find the cause.',
  },
  { key: 'brief', name: 'Shift briefings', blurb: 'At 06:00, 14:00 and 22:00.' },
  {
    key: 'test',
    name: 'Test timing proposals in the simulator first',
    blurb: '15 min, same arrivals, result attached.',
  },
  { key: 'wave', name: 'Look for green waves', blurb: 'Junctions on the same road.' },
  {
    key: 'chatActions',
    name: 'Make changes from chat',
    blurb:
      'The assistant builds a card; you approve it. Off means it is offered no tool that changes anything.',
  },
];
