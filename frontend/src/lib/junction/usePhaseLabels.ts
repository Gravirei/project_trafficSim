'use client';

import { useTranslations } from 'next-intl';
import type { ApiTimingPlan } from '@/lib/api/types';
import { phaseLabel } from './phaseLabel';

/**
 * Every phase of a plan, named by what it serves, in the reader's language.
 * The stored English name is never what a reader sees.
 */
export function usePhaseLabels(plan: ApiTimingPlan | null): string[] {
  const t = useTranslations('junction');
  if (!plan) return [];
  return plan.phases.map((phase) => phaseLabel(phase, plan.legNames, t));
}
