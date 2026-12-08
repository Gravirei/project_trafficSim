import { z } from 'zod';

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
      thru: z.number().min(1).max(120).optional(),
      left: z.number().min(1).max(120).optional(),
      yellow: z.number().min(1).max(20).optional(),
      allred: z.number().min(0).max(10).optional(),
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
