/**
 * The shapes the analysers share.
 *
 * Every analyser is a pure function over data the runner has already fetched,
 * so it can be unit tested without a database and without a model. A model, when
 * one is configured, may only rewrite the prose these findings carry.
 */

import type { I18nText } from '../../i18n/text';

export interface AlertSample {
  id: string;
  junctionId: string;
  rule: string;
  severity: string;
  openedAt: Date;
  resolvedAt: Date | null;
}

export interface JunctionSample {
  junctionId: string;
  code: string;
  name: string;
  mode: string;
  /** Windowed average wait over the analyser's window, in seconds. */
  avgWait: number;
  /** The same junction's own adaptive baseline, in seconds. */
  baselineWait: number;
  /** Vehicles served per snapshot, as a demand proxy. */
  demand: number;
  cycles: number;
  maxOuts: number;
  watchdogTrips: number;
  /** The leg codes, so a phase can be named by the approaches it serves. */
  legNames: string[];
  /** Per phase, over the controller's window: greens served, greens that maxed out, and the limit. */
  phases: Array<{
    name: string;
    /** Which approach each movement uses, so a message can name the phase. */
    moves: ReadonlyArray<readonly [number, string]>;
    greens: number;
    maxOuts: number;
    maxGreen: number;
  }>;
}

export interface CommandSample {
  junctionId: string;
  action: string;
  at: Date;
  actor: string | null;
}

export interface Finding {
  /** Stable key, so a re-run updates an open item instead of adding another. */
  key: string;
  title: string;
  /** The same title as a message key and its parameters. */
  titleI18n: I18nText;
  analysis: string;
  /** The analysis as a message key, when a template wrote it. */
  analysisI18n?: I18nText;
  confidence: number;
  severity: 'info' | 'warning' | 'critical';
}

export function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * q) - 1));
  return sorted[index];
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return quantile(sorted, 0.5);
}

export function round(value: number, places = 1): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}
