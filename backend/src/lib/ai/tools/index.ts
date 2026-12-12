import type { ChatTool } from '../provider';
import { ACT_TOOLS, proposalFrom } from './act';
import { READ_TOOLS } from './read';
import { CONSOLE_TOOLS } from './console';
import { ACTION_TOOLS } from './actions';
import { SETTINGS_TOOLS } from './settings';
import { ACTIONS } from '../actions/registry';
import { actorFor } from '../actions/service';
import { ToolError, type ToolContext, type ToolDefinition, type ToolOutput } from './types';
import type { I18nText } from '../../i18n/text';
import { logger } from '../../../config/logger';

/**
 * The tool registry, and the choice of which tools the model is shown.
 *
 * A tool the model asks for is looked up here by name, so a name the model
 * invented — however plausible — resolves to nothing and is refused. The
 * arguments are then parsed and validated against the tool's own schema before
 * the tool body runs.
 */

export const TOOLS: ToolDefinition[] = [
  ...READ_TOOLS,
  ...CONSOLE_TOOLS,
  ...ACT_TOOLS,
  ...ACTION_TOOLS,
  ...SETTINGS_TOOLS,
];

const BY_NAME = new Map(TOOLS.map((tool) => [tool.name, tool]));
const ACTION_DEFINITIONS = new Map(ACTIONS.map((action) => [action.kind, action]));

/** The most tools one model call is shown. */
export const MAX_TOOLS = 15;

/** Whether this caller may be offered a tool at all. */
function offered(tool: ToolDefinition, ctx: ToolContext): boolean {
  const definition = ACTION_DEFINITIONS.get(tool.name);
  if (definition) {
    // An action tool builds a card a person approves, so autonomy does not
    // gate it: nothing is applied by the AI alone. It is offered while
    // "Make changes from chat" is on, and only to a caller its gate allows.
    if (ctx.config.capabilities.chatActions === false) return false;
    return true;
  }

  // With autonomy off the assistant does not write to the inbox either, so
  // those tools are not even offered — the model cannot try one and be refused.
  if (!tool.readOnly && ctx.config.autonomy === 'off') return false;
  if (tool.name === 'run_experiment' && !ctx.config.capabilities.test) return false;
  return tool.allowed ? tool.allowed(ctx) : true;
}

function toChatTool(tool: ToolDefinition): ChatTool {
  return {
    type: 'function' as const,
    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
  };
}

/** Every tool this caller may be offered, as the model sees them. */
export async function toolSpecs(ctx: ToolContext): Promise<ChatTool[]> {
  const actor = await actorFor(ctx.userId, ctx.role);
  return TOOLS.filter((tool) => {
    if (!offered(tool, ctx)) return false;
    const definition = ACTION_DEFINITIONS.get(tool.name);
    return definition ? definition.allowed(actor) : true;
  }).map(toChatTool);
}

/** Which groups a page makes relevant. */
function groupsForRoute(route: string): string[] {
  if (route.startsWith('/app/admin/maintainers') || route.startsWith('/app/admin/subsystems')) {
    return ['maintainers'];
  }
  if (route.startsWith('/app/admin/ai') || route.startsWith('/app/inbox')) return ['ai'];
  if (
    route.startsWith('/app/analytics') ||
    route.startsWith('/app/history') ||
    route.startsWith('/app/experiments')
  ) {
    return ['analytics'];
  }
  if (
    route.startsWith('/app/map') ||
    route.startsWith('/app/my-junctions') ||
    route.startsWith('/app/desk')
  ) {
    return ['junctions'];
  }
  return [];
}

export interface ToolSelection {
  specs: ChatTool[];
  /** The groups the model was shown, for the log. */
  groups: string[];
}

/**
 * The tools one model call is shown.
 *
 * Core is always there; a group joins it when the page is about it, when the
 * message names something in it, or when the conversation already used it. The
 * list is then cut to fifteen, because a model handed every tool reaches for
 * the wrong one.
 */
export async function selectTools(
  ctx: ToolContext,
  opts: { route: string; message: string; used: string[] }
): Promise<ToolSelection> {
  const actor = await actorFor(ctx.userId, ctx.role);
  const candidates = TOOLS.filter((tool) => {
    if (!offered(tool, ctx)) return false;
    const definition = ACTION_DEFINITIONS.get(tool.name);
    return definition ? definition.allowed(actor) : true;
  });

  const routeGroups = groupsForRoute(opts.route);
  const needle = opts.message.toLowerCase();
  const used = new Set(opts.used);

  const scored = candidates.map((tool) => {
    const group = tool.group ?? 'core';
    let score = 0;
    if (group === 'core') score += 5;
    if (routeGroups.includes(group)) score += 3;
    if ((tool.keywords ?? []).some((word) => needle.includes(word.toLowerCase()))) score += 4;
    if (used.has(tool.name)) score += 2;
    return { tool, score };
  });

  scored.sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name));
  const chosen = scored.filter((entry) => entry.score > 0).slice(0, MAX_TOOLS);
  const specs = chosen.map((entry) => toChatTool(entry.tool));
  const groups = [...new Set(chosen.map((entry) => entry.tool.group ?? 'core'))];

  logger.info(
    { route: opts.route, groups, tools: specs.length, offered: candidates.length },
    'assistant tools selected'
  );

  return { specs, groups };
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
  /** The action a write tool created, which the panel renders as a card. */
  action?: { id: string; summary: string };
  /** A page the assistant offered to open. */
  navigate?: { href: string; title: I18nText; path: string; note?: I18nText };
  /** A card the server built for the panel, with the numbers already in it. */
  card?: { type: string; payload: unknown };
  /** The reader's own language and/or theme, which the panel applies at once. */
  preferences?: { locale?: string; theme?: string };
  /** The sidebar's settings menu, which is not a page the panel can open. */
  openSettings?: boolean;
  /** Something the assistant can never do, which the panel renders as a refusal card. */
  refusal?: {
    topic: string;
    title: I18nText;
    explanation: I18nText;
    tabs: Array<{ label: string; tab: string }>;
  };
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

  // Being shown a tool is not what allows it: the same gate runs here, so a
  // name the model guessed cannot reach something it was never offered.
  if (!offered(tool, ctx)) {
    return { ok: false, name, error: 'That tool is not available to this account.', content: '' };
  }
  const definition = ACTION_DEFINITIONS.get(name);
  if (definition && !definition.allowed(await actorFor(ctx.userId, ctx.role))) {
    return { ok: false, name, error: 'That change is not one this account may make.', content: '' };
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
    const action =
      typeof output.actionId === 'string'
        ? { id: output.actionId, summary: String(output.summary ?? 'Change') }
        : undefined;
    const navigate =
      output.navigate && typeof output.navigate === 'object'
        ? (output.navigate as { href: string; title: I18nText; path: string; note?: I18nText })
        : undefined;
    const refusal =
      output.refusal && typeof output.refusal === 'object'
        ? (output.refusal as NonNullable<ToolCallResult['refusal']>)
        : undefined;
    const card =
      output.card && typeof output.card === 'object'
        ? (output.card as { type: string; payload: unknown })
        : undefined;
    const preferences =
      output.preferences && typeof output.preferences === 'object'
        ? (output.preferences as { locale?: string; theme?: string })
        : undefined;
    return {
      ok: true,
      name,
      output,
      content: JSON.stringify(output),
      proposal: proposalFrom(output) ?? undefined,
      action,
      navigate,
      refusal,
      card,
      preferences,
      openSettings: output.openSettings === true,
    };
  } catch (err) {
    if (err instanceof ToolError) {
      return { ok: false, name, error: err.message, content: '' };
    }
    logger.warn({ err, tool: name }, 'assistant tool failed');
    return { ok: false, name, error: 'The tool failed and returned nothing.', content: '' };
  }
}

export { READ_TOOLS, ACT_TOOLS, ACTION_TOOLS, CONSOLE_TOOLS, SETTINGS_TOOLS };
export type { ToolContext, ToolDefinition, ToolOutput };
