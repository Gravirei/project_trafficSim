import { z } from 'zod';
import { TIMING_LIMITS } from '../engine/sim/constants';

/**
 * Validation for commands arriving over the socket.
 *
 * The REST routes validate with zod; the socket path must too, or a client can
 * set a junction's mode to an arbitrary string and have it broadcast to every
 * viewer, or send a demand value that is not an array at all.
 */
export const commandSchema = z.discriminatedUnion('kind', [
  z
    .object({ kind: z.literal('setMode'), mode: z.enum(['fixed', 'actuated', 'manual', 'ai']) })
    .strict(),
  z.object({ kind: z.literal('forcePhase'), phase: z.number().int().min(0).max(15) }).strict(),
  z.object({ kind: z.literal('advancePhase') }).strict(),
  z.object({ kind: z.literal('pedCall'), side: z.number().int().min(0).max(15) }).strict(),
  z.object({ kind: z.literal('preempt'), leg: z.number().int().min(0).max(15) }).strict(),
  z.object({ kind: z.literal('reset') }).strict(),
  z
    .object({
      kind: z.literal('setTiming'),
      yellow: z.number().min(TIMING_LIMITS.yellow.min).max(TIMING_LIMITS.yellow.max).optional(),
      allred: z.number().min(TIMING_LIMITS.allred.min).max(TIMING_LIMITS.allred.max).optional(),
      phases: z
        .array(
          z
            .object({
              idx: z.number().int().min(0).max(15),
              green: z.number().min(TIMING_LIMITS.range.min).max(TIMING_LIMITS.thru.max).optional(),
              minGreen: z
                .number()
                .min(TIMING_LIMITS.range.min)
                .max(TIMING_LIMITS.range.max)
                .optional(),
              maxGreen: z
                .number()
                .min(TIMING_LIMITS.range.min)
                .max(TIMING_LIMITS.range.max)
                .optional(),
            })
            .strict()
        )
        .max(8)
        .optional(),
      /** Deprecated: a through or left green still means every phase of that kind. */
      thru: z.number().min(TIMING_LIMITS.thru.min).max(TIMING_LIMITS.thru.max).optional(),
      left: z.number().min(TIMING_LIMITS.left.min).max(TIMING_LIMITS.left.max).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('setDemand'),
      demand: z.array(z.number().min(0).max(120)).max(8),
    })
    .strict(),
]);

export type ValidatedCommand = z.infer<typeof commandSchema>;
