import { z } from 'zod';
import type { Role } from '../../../models/user.model';
import type { AgentConfig } from '../../../models/ai.model';

/**
 * The shape every tool shares.
 *
 * A tool is a typed function over a validated argument object. Nothing the
 * model writes reaches a tool without passing its schema, and every tool runs
 * with the caller's own scope — the model cannot widen it by asking.
 */

export interface ToolContext {
  userId: number;
  role: Role;
  /** Junctions this caller may act on; null means every junction. */
  junctionIds: string[] | null;
  /** What a maintainer holds; an administrator holds none and passes anyway. */
  permissions?: string[];
  config: AgentConfig;
  conversationId: string | null;
  /** Sandbox runs already spent in this conversation. */
  experimentRuns: number;
  /** The language the reader is looking at, when the client sent it. */
  locale?: string;
  /** The theme the reader is looking at, when the client sent it. */
  theme?: string;
}

export type ToolOutput = Record<string, unknown>;

export interface ToolDefinition<S extends z.ZodTypeAny = z.ZodTypeAny> {
  name: string;
  description: string;
  schema: S;
  /** The same arguments as JSON Schema, which is what the model is shown. */
  parameters: Record<string, unknown>;
  /** Read-only tools are the ones the "used" chips show as evidence. */
  readOnly: boolean;
  /** Which group the tool selector draws it from. */
  group?: string;
  /** Words that make the tool relevant to a message. */
  keywords?: string[];
  /** For an action tool: the level its card carries. */
  level?: number;
  /** Whether this caller may be offered the tool at all. */
  allowed?(ctx: ToolContext): boolean;
  run(ctx: ToolContext, args: z.infer<S>): Promise<ToolOutput>;
}

/** An object schema for the model's tool list, without an empty `required`. */
export function objectSchema(
  properties: Record<string, unknown>,
  required: string[] = []
): Record<string, unknown> {
  const schema: Record<string, unknown> = {
    type: 'object',
    properties,
    additionalProperties: false,
  };
  if (required.length > 0) schema.required = required;
  return schema;
}

/** A tool that failed in a way the model should see and can correct. */
export class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolError';
  }
}

export interface JunctionRef {
  id: string;
  code: string;
  name: string;
  legs: number;
}

/** Whether this caller may read or act on a junction. */
export function inScope(ctx: ToolContext, junctionId: string): boolean {
  return ctx.junctionIds === null || ctx.junctionIds.includes(junctionId);
}

/** The scope as a filter the query models understand. */
export function scopeFilter(ctx: ToolContext): string[] | null {
  return ctx.junctionIds;
}

/**
 * Turns a junction code the model wrote — "T14", "t14", "T-14" — into the
 * junction it means. A code is the only junction name the model is shown, so
 * this is also the only way it can address one.
 */
export function normaliseCode(code: string): string {
  return code
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}
