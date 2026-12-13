import { flattenKeys } from '../text';

/**
 * Every message key a refusal card and a navigation card send.
 *
 * An emitter takes its keys from here and nowhere else, so what is sent cannot
 * drift from what the message files hold.
 */
export const KEYS = {
  refusal: {
    autonomy: {
      title: 'server.assistant.refusal.autonomy.title',
      explanation: 'server.assistant.refusal.autonomy.explanation',
    },
    limits: {
      title: 'server.assistant.refusal.limits.title',
      explanation: 'server.assistant.refusal.limits.explanation',
    },
    permissions: {
      title: 'server.assistant.refusal.permissions.title',
      explanation: 'server.assistant.refusal.permissions.explanation',
    },
    model: {
      title: 'server.assistant.refusal.model.title',
      explanation: 'server.assistant.refusal.model.explanation',
    },
    secrets: {
      title: 'server.assistant.refusal.secrets.title',
      explanation: 'server.assistant.refusal.secrets.explanation',
    },
    audit: {
      title: 'server.assistant.refusal.audit.title',
      explanation: 'server.assistant.refusal.audit.explanation',
    },
    scope: {
      title: 'server.assistant.refusal.scope.title',
      explanation: 'server.assistant.refusal.scope.explanation',
    },
  },
  nav: {
    dashboard: 'server.assistant.nav.dashboard',
    map: 'server.assistant.nav.map',
    analytics: 'server.assistant.nav.analytics',
    history: 'server.assistant.nav.history',
    experiments: 'server.assistant.nav.experiments',
    inbox: 'server.assistant.nav.inbox',
    maintainers: 'server.assistant.nav.maintainers',
    zones: 'server.assistant.nav.zones',
    aiControl: 'server.assistant.nav.aiControl',
    audit: 'server.assistant.nav.audit',
    junctionDesk: 'server.assistant.nav.junctionDesk',
    timingPlan: 'server.assistant.nav.timingPlan',
    timingPlans: 'server.assistant.nav.timingPlans',
    historyJunction: 'server.assistant.nav.historyJunction',
    rounded: 'server.assistant.nav.rounded',
  },
} as const;

export const KEY_LIST = flattenKeys(KEYS);
