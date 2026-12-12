import { ACTIONS } from '../actions/registry';
import { ActionError, contextFor, createAction } from '../actions/service';
import { ToolError, type ToolContext, type ToolDefinition, type ToolOutput } from './types';

/**
 * The tools that can change something.
 *
 * None of them changes anything. A tool validates its arguments and writes an
 * action; the server builds the card, and the change happens when a person
 * approves it. What the model is told is only that a card is waiting.
 */

function familyOf(kind: string): string {
  if (['set_shifts', 'set_leave', 'assign_zone'].includes(kind)) return 'actions:schedule';
  if (['set_timing', 'respond_to_limit_request', 'undo_timing_change'].includes(kind)) {
    return 'junctions';
  }
  if (['set_mode', 'acknowledge_alert', 'create_work_order', 'emergency_stop'].includes(kind)) {
    return 'actions:junction';
  }
  return 'actions:people';
}

export const ACTION_TOOLS: ToolDefinition[] = ACTIONS.map((definition) => ({
  name: definition.kind,
  description: definition.description,
  schema: definition.schema,
  parameters: definition.parameters,
  readOnly: false,
  group: familyOf(definition.kind),
  keywords: definition.keywords,
  level: definition.level,
  async run(ctx: ToolContext, args: Record<string, unknown>): Promise<ToolOutput> {
    const actionCtx = await contextFor({
      userId: ctx.userId,
      role: ctx.role,
      junctionIds: ctx.junctionIds,
      config: ctx.config,
      conversationId: ctx.conversationId,
    });

    try {
      const created = await createAction(actionCtx, definition.kind, args);
      // The model is told only this. The card is built by the server.
      return {
        actionId: created.actionId,
        status: 'awaiting approval',
        summary: created.summary,
      };
    } catch (err) {
      if (err instanceof ActionError) throw new ToolError(err.message);
      throw err;
    }
  },
}));
