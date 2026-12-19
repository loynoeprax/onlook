import type { HarnessId } from '@studio/events';
import { t } from '@studio/i18n';
import { detectedCodexRoot } from '../../codex/locate.js';
import { prepareCodexForSession } from '../../codex/index.js';
import { log } from '../../log/index.js';
import { resolvedHarness } from '../../settings/resolve.js';
import { stateRoot } from '../../state/root.js';
import type { AgentBackend } from '../backend.js';
import { agyBin } from '../acp/index.js';
import { checkHealth, resolveCodex } from './resolve.js';
import { AppServerSession } from './session.js';
import type { AppServerSessionOptions } from './session.js';
import { devSwitches } from '../../env/dev-switches.js';
import { wslProject } from '../../env/wsl.js';


const logger = log('agent-host');

export function selectedHarness(): HarnessId {
  const chosen = resolvedHarness();
  if (chosen !== undefined) return chosen;
  if (devSwitches.stateRoot !== undefined || devSwitches.agentProbe !== undefined) return 'claude';
  return agyBin() !== undefined ? 'antigravity' : 'claude';
}

/** Prefer explicit override, then a healthy managed install, then a healthy system install (Linux). */
export function codexRoot(): string | undefined {
  return detectedCodexRoot();
}

/** Always a session: returning nothing on an unusable codex made the host fall through to Claude. */
export function createAppServerSession(
  options: Omit<AppServerSessionOptions, 'codexRoot' | 'captureRoot'>,
): AgentBackend {
  const root = codexRoot();
  const wsl = wslProject(options.cwd);
  const problem = wsl !== undefined || devSwitches.codexRoot === undefined ? undefined : setupProblem(root);
  logger.info('preparing codex');

  return new AppServerSession({
    ...options,
    codexRoot: root ?? '',
    captureRoot: stateRoot(),
    ...(wsl === undefined ? { prepare: prepareCodexForSession } : {}),
    ...(problem === undefined ? {} : { setupProblem: problem }),
    // Without this, reasoning items arrive with empty summary and content.
    reasoningSummary: 'detailed',
  });
}

function setupProblem(root: string | undefined): string | undefined {
  if (root === undefined) return t('chat.codex.notLocated');
  const health = checkHealth(resolveCodex(root), root);
  if (health.ok) return undefined;
  logger.warn('codex install unusable', { problems: health.problems.join('; ') });
  return t('chat.codex.unusable');
}
