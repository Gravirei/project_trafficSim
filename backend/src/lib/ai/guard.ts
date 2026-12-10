import { AiModel } from '../../models/ai.model';
import { simServer } from '../../engine/simServer';

/**
 * The rules that sit in front of every command, whichever path it arrives on.
 *
 * They live here rather than in a route so the REST call and the socket cannot
 * disagree about what is allowed.
 */

/**
 * At most `aiModeMax` junctions may run in AI mode, and only junctions inside
 * the AI's scope. Returns a reason to refuse, or null when the change is fine.
 */
export async function aiModeRefusal(junctionId: string, mode: string): Promise<string | null> {
  if (mode !== 'ai') return null;

  const config = await AiModel.getPublicConfig();
  if (!config) return null;

  if (config.junctionScope.length > 0 && !config.junctionScope.includes(junctionId)) {
    return 'This junction is outside the AI scope';
  }

  const inAiMode = simServer
    .networkStatus()
    .filter((s) => s.mode === 'ai')
    .map((s) => s.id);
  if (inAiMode.includes(junctionId)) return null;

  if (inAiMode.length >= config.limits.aiModeMax) {
    return `Only ${config.limits.aiModeMax} junctions may run in AI mode`;
  }
  return null;
}
