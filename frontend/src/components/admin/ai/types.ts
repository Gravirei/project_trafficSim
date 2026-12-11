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
 *
 * Nothing here holds display text: every name, blurb and label is a key under
 * the `aiControl` namespace, which the panes translate at render time.
 */

export type AiTab =
  'overview' | 'autonomy' | 'model' | 'budget' | 'safety' | 'junctions' | 'data' | 'log';

export const TABS: Array<{ key: AiTab; labelKey: string }> = [
  { key: 'overview', labelKey: 'tabs.overview' },
  { key: 'autonomy', labelKey: 'tabs.autonomy' },
  { key: 'model', labelKey: 'tabs.model' },
  { key: 'budget', labelKey: 'tabs.budget' },
  { key: 'safety', labelKey: 'tabs.safety' },
  { key: 'junctions', labelKey: 'tabs.junctions' },
  { key: 'data', labelKey: 'tabs.data' },
  { key: 'log', labelKey: 'tabs.log' },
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
  autonomy: 'sections.autonomy',
  actionPolicy: 'sections.autonomy',
  provider: 'sections.model',
  baseUrl: 'sections.model',
  model: 'sections.model',
  fallbackModel: 'sections.model',
  apiKey: 'sections.model',
  dailyCapUsd: 'sections.budget',
  warnPct: 'sections.budget',
  reviewIntervalS: 'sections.budget',
  maxTokens: 'sections.budget',
  limits: 'sections.safetyLimits',
  modelMeta: 'sections.modelDetails',
  junctionScope: 'sections.junctions',
  privacy: 'sections.data',
  capabilities: 'sections.data',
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
export const PROVIDERS: Record<ApiAiProvider, { nameKey: string; blurbKey: string; url: string }> =
  {
    openai: {
      nameKey: 'providers.openai.name',
      blurbKey: 'providers.openai.blurb',
      url: 'https://api.openai.com/v1',
    },
    openrouter: {
      nameKey: 'providers.openrouter.name',
      blurbKey: 'providers.openrouter.blurb',
      url: 'https://openrouter.ai/api/v1',
    },
    ollama: {
      nameKey: 'providers.ollama.name',
      blurbKey: 'providers.ollama.blurb',
      url: 'http://localhost:11434/v1',
    },
    custom: {
      nameKey: 'providers.custom.name',
      blurbKey: 'providers.custom.blurb',
      url: 'http://localhost:4599/v1',
    },
  };

export const ACTIONS: Array<{ key: ApiAiAction; nameKey: string; neverAuto: boolean }> = [
  { key: 'timing', nameKey: 'actions.timing', neverAuto: false },
  { key: 'prefer', nameKey: 'actions.prefer', neverAuto: false },
  { key: 'wo', nameKey: 'actions.wo', neverAuto: false },
  { key: 'mode', nameKey: 'actions.mode', neverAuto: true },
  { key: 'wave', nameKey: 'actions.wave', neverAuto: true },
  { key: 'rule', nameKey: 'actions.rule', neverAuto: true },
];

export const LEVELS: Array<{
  key: ApiAutonomy;
  nameKey: string;
  blurbKey: string;
  warn?: boolean;
}> = [
  { key: 'off', nameKey: 'levels.off.name', blurbKey: 'levels.off.blurb' },
  { key: 'suggest', nameKey: 'levels.suggest.name', blurbKey: 'levels.suggest.blurb' },
  { key: 'auto', nameKey: 'levels.auto.name', blurbKey: 'levels.auto.blurb', warn: true },
];

export const PRIVACY: Array<{
  key: keyof AiDraft['privacy'] | 'queues' | 'guard';
  nameKey: string;
  blurbKey: string;
  locked?: boolean;
}> = [
  { key: 'queues', nameKey: 'privacy.queues.name', blurbKey: 'privacy.queues.blurb', locked: true },
  { key: 'hist', nameKey: 'privacy.hist.name', blurbKey: 'privacy.hist.blurb', locked: true },
  { key: 'alerts', nameKey: 'privacy.alerts.name', blurbKey: 'privacy.alerts.blurb', locked: true },
  { key: 'names', nameKey: 'privacy.names.name', blurbKey: 'privacy.names.blurb' },
  { key: 'guard', nameKey: 'privacy.guard.name', blurbKey: 'privacy.guard.blurb', locked: true },
];

export const CAPABILITIES: Array<{ key: ApiAiCapability; nameKey: string; blurbKey: string }> = [
  { key: 'orb', nameKey: 'capabilities.orb.name', blurbKey: 'capabilities.orb.blurb' },
  { key: 'review', nameKey: 'capabilities.review.name', blurbKey: 'capabilities.review.blurb' },
  {
    key: 'incidents',
    nameKey: 'capabilities.incidents.name',
    blurbKey: 'capabilities.incidents.blurb',
  },
  { key: 'brief', nameKey: 'capabilities.brief.name', blurbKey: 'capabilities.brief.blurb' },
  { key: 'test', nameKey: 'capabilities.test.name', blurbKey: 'capabilities.test.blurb' },
  { key: 'wave', nameKey: 'capabilities.wave.name', blurbKey: 'capabilities.wave.blurb' },
  {
    key: 'chatActions',
    nameKey: 'capabilities.chatActions.name',
    blurbKey: 'capabilities.chatActions.blurb',
  },
];
