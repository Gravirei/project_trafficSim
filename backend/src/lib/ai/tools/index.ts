import type { ChatTool } from '../provider';
import { ACT_TOOLS, proposalFrom } from './act';
import { READ_TOOLS } from './read';
import { ToolError, type ToolContext, type ToolDefinition, type ToolOutput } from './types';
import { logger } from '../../../config/logger';

/**
 * The tool registry.
 *
 * A tool the model asks for is looked up here by name, so a name the model
 * invented — however plausible — resolves to nothing and is refused. The
 * arguments are then parsed and validated against the tool's own schema before
 * the tool body runs.
 */

export const TOOLS: ToolDefinition[] = [...READ_TOOLS, ...ACT_TOOLS];

const BY_NAME = new Map(TOOLS.map((tool) => [tool.name, tool]));

/** The tools this caller may be offered, as the model sees them. */
export function toolSpecs(ctx: ToolContext): ChatTool[] {
  return TOOLS.filter((tool) => {
    // With autonomy off the assistant only reads, so the writing tools are
    // not even offered — the model cannot try one and be refused.
    if (!tool.readOnly && ctx.config.autonomy === 'off') return false;
    if (tool.name === 'run_experiment' && !ctx.config.capabilities.test) return false;
    return true;
  }).map((tool) => ({
    type: 'function' as const,
    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
  }));
}

export interface ToolCallResult {
  ok: boolean;
  name: string;
  /** What the model is shown, as JSON text. */
  content: string;
  output?: ToolOutput;
  error?: string;
  /** The suggestion a proposal tool created, if any. */
  proposal?: { id: string; title: string };
}

/** A one-line summary of the arguments, for the "used" chip in the panel. */
export function shortArgs(args: unknown): string {
  if (typeof args !== 'object' || args === null) return '';
  const parts: string[] = [];
  for (const [key, value] of Object.entries(args as Record<string, unknown>)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      parts.push(`${key}: ${String(value)}`);
    }
    if (parts.length === 2) break;
  }
  return parts.join(', ').slice(0, 60);
}

/** Runs one tool call and turns whatever happens into something the model can read. */
export async function callTool(
  name: string,
  ctx: ToolContext,
  rawArguments: string
): Promise<ToolCallResult> {
  const tool = BY_NAME.get(name);
  if (!tool) {
    return { ok: false, name, error: `There is no tool called "${name}".`, content: '' };
  }

  let parsed: unknown;
  try {
    parsed = rawArguments.trim() === '' ? {} : JSON.parse(rawArguments);
  } catch {
    return { ok: false, name, error: 'The arguments were not valid JSON.', content: '' };
  }

  const validation = tool.schema.safeParse(parsed);
  if (!validation.success) {
    const issue = validation.error.issues[0];
    const path = issue.path.join('.');
    return {
      ok: false,
      name,
      error: `Invalid arguments${path ? ` for ${path}` : ''}: ${issue.message}`,
      content: '',
    };
  }

  try {
    const output = await tool.run(ctx, validation.data);
    return {
      ok: true,
      name,
      output,
      content: JSON.stringify(output),
      proposal: proposalFrom(output) ?? undefined,
    };
  } catch (err) {
    if (err instanceof ToolError) {
      return { ok: false, name, error: err.message, content: '' };
    }
    logger.warn({ err, tool: name }, 'assistant tool failed');
    return { ok: false, name, error: 'The tool failed and returned nothing.', content: '' };
  }
}

export { READ_TOOLS, ACT_TOOLS };
export type { ToolContext, ToolDefinition, ToolOutput };
