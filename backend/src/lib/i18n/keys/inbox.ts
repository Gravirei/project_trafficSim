import { flattenKeys } from '../text';

/**
 * Every message key the analysers and the inbox send for a suggestion, an
 * incident or an inbox row.
 *
 * An emitter takes its keys from here and nowhere else, so what is sent cannot
 * drift from what the message files hold: the check that compares this list
 * with the four part files fails when the two disagree.
 */
export const KEYS = {
  /** The incident a hardware rule that cannot hold still is folded into. */
  flapping: {
    title: 'server.inbox.flapping.title',
    analysis: 'server.inbox.flapping.analysis',
  },
  /** The suggestion that raises the rule's debounce. */
  debounce: {
    title: 'server.inbox.debounce.title',
    whyCounts: 'server.inbox.debounce.whyCounts',
    whyOpen: 'server.inbox.debounce.whyOpen',
    whySelfCleared: 'server.inbox.debounce.whySelfCleared',
  },
  /** The incident several alerts at one junction are folded into. */
  junction: {
    title: 'server.inbox.junction.title',
    analysisCause: 'server.inbox.junction.analysisCause',
    analysisNoCause: 'server.inbox.junction.analysisNoCause',
  },
  /** The suggestion that puts a junction back into adaptive control. */
  mode: {
    title: 'server.inbox.mode.title',
    whyWait: 'server.inbox.mode.whyWait',
    whyRatio: 'server.inbox.mode.whyRatio',
  },
  /** The suggestion that raises a maximum green. */
  maxOut: {
    title: 'server.inbox.maxOut.title',
    whyShare: 'server.inbox.maxOut.whyShare',
    whyCeiling: 'server.inbox.maxOut.whyCeiling',
  },
  /** The suggestion that plans a green wave along a corridor. */
  wave: {
    title: 'server.inbox.wave.title',
    whyJunctions: 'server.inbox.wave.whyJunctions',
    whyOffsets: 'server.inbox.wave.whyOffsets',
    whyCycle: 'server.inbox.wave.whyCycle',
  },
  /** The work order drafted from an incident. */
  workOrder: {
    title: 'server.inbox.workOrder.title',
    why: 'server.inbox.workOrder.why',
  },
  /** What an administrator did when they undid a maintainer's timing change. */
  undone: {
    title: 'server.inbox.timingUndone.title',
    analysis: 'server.inbox.timingUndone.analysis',
  },
  /** The notice an administrator gets when a maintainer changes a plan. */
  changed: {
    title: 'server.inbox.timingChanged.title',
    analysis: 'server.inbox.timingChanged.analysis',
  },
  /** The request to widen a limit the AI keeps hitting. */
  widen: {
    title: 'server.inbox.widen.title',
    whyShare: 'server.inbox.widen.whyShare',
    whyQueue: 'server.inbox.widen.whyQueue',
    whyAsks: 'server.inbox.widen.whyAsks',
  },
  /** What happened to something in a maintainer's zones, for them to read. */
  outcome: {
    suggestionApprovedTitle: 'server.inbox.outcome.suggestionApprovedTitle',
    suggestionApprovedBody: 'server.inbox.outcome.suggestionApprovedBody',
    suggestionRejectedTitle: 'server.inbox.outcome.suggestionRejectedTitle',
    suggestionRejectedBody: 'server.inbox.outcome.suggestionRejectedBody',
    suggestionUndoneTitle: 'server.inbox.outcome.suggestionUndoneTitle',
    suggestionUndoneBody: 'server.inbox.outcome.suggestionUndoneBody',
    timingUndoneTitle: 'server.inbox.outcome.timingUndoneTitle',
    timingUndoneBody: 'server.inbox.outcome.timingUndoneBody',
    incidentClosedTitle: 'server.inbox.outcome.incidentClosedTitle',
    incidentClosedBody: 'server.inbox.outcome.incidentClosedBody',
  },
  /** What a maintainer did, for the administrators to read. */
  maintainer: {
    closedTitle: 'server.inbox.maintainer.closedTitle',
    closedBody: 'server.inbox.maintainer.closedBody',
    workOrderTitle: 'server.inbox.maintainer.workOrderTitle',
    workOrderBody: 'server.inbox.maintainer.workOrderBody',
  },
  /** The suggestion an AI review left for a person to approve. */
  review: {
    title: 'server.inbox.review.title',
    whyWait: 'server.inbox.review.whyWait',
    whyQueue: 'server.inbox.review.whyQueue',
  },
  /** The inbox item raised when a junction is left in manual mode. */
  manualIdle: {
    title: 'server.inbox.manualIdle.title',
    analysis: 'server.inbox.manualIdle.analysis',
  },
  /** What an AI decision row is called in the inbox. */
  decision: {
    title: 'server.inbox.decision.title',
    applied: 'server.inbox.decision.applied',
    proposedOnly: 'server.inbox.decision.proposedOnly',
    refused: 'server.inbox.decision.refused',
  },
  /** What a briefing row is called in the inbox. */
  briefing: {
    title: 'server.inbox.briefing.title',
  },
} as const;

export const KEY_LIST = flattenKeys(KEYS);
