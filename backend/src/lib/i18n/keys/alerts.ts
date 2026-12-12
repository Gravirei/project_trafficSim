import { flattenKeys } from '../text';

/**
 * Every message key the alert engine and the inbox send for an alert.
 *
 * An emitter takes its keys from here and nowhere else, so what is sent cannot
 * drift from what the message files hold: the check that compares this list
 * with the four part files fails when the two disagree.
 */
export const KEYS = {
  queueOverflow: {
    title: 'server.alerts.queueOverflow.title',
    detail: 'server.alerts.queueOverflow.detail',
  },
  longWait: {
    title: 'server.alerts.longWait.title',
    detail: 'server.alerts.longWait.detail',
  },
  detectorFault: {
    title: 'server.alerts.detectorFault.title',
    detail: 'server.alerts.detectorFault.detail',
  },
  commsLoss: {
    title: 'server.alerts.commsLoss.title',
    // The detail names the cabinet's comms state, so each state is its own
    // message rather than an English word passed in as a parameter.
    detailOnline: 'server.alerts.commsLoss.detailOnline',
    detailDegraded: 'server.alerts.commsLoss.detailDegraded',
    detailOffline: 'server.alerts.commsLoss.detailOffline',
    detailUnknown: 'server.alerts.commsLoss.detailUnknown',
  },
  batteryPower: {
    title: 'server.alerts.batteryPower.title',
    detail: 'server.alerts.batteryPower.detail',
  },
  phaseDrift: {
    title: 'server.alerts.phaseDrift.title',
    detail: 'server.alerts.phaseDrift.detail',
  },
  aiFallback: {
    title: 'server.alerts.aiFallback.title',
    detailInactive: 'server.alerts.aiFallback.detailInactive',
    detailKept: 'server.alerts.aiFallback.detailKept',
  },
  /** A junction left in manual mode with nobody at it. */
  manualIdle: {
    title: 'server.alerts.manualIdle.title',
    detail: 'server.alerts.manualIdle.detail',
  },
  /** The agent's note on one alert, in the inbox reading pane. */
  triage: {
    muted: 'server.alerts.triage.muted',
    linked: 'server.alerts.triage.linked',
    resolved: 'server.alerts.triage.resolved',
    none: 'server.alerts.triage.none',
  },
} as const;

export const KEY_LIST = flattenKeys(KEYS);
