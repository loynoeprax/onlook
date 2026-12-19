import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { AgentConnection } from '@studio/events';
import { devSwitches } from '../../env/dev-switches.js';
import { userEnvSync } from '../../env/shell-env.js';
import { log } from '../../log/index.js';
import type { AgentBackend } from '../backend.js';
import { StdioRpc } from './rpc.js';
import { AcpSession, type AcpSessionOptions } from './session.js';

const logger = log('agent-host');

function which(binary: string): string | undefined {
  try {
    const found = execFileSync('which', [binary], {
      encoding: 'utf8',
      env: userEnvSync() ?? process.env,
    }).trim();
    return found === '' ? undefined : found;
  } catch {
    return undefined;
  }
}

export function agyBin(): string | undefined {
  if (devSwitches.agyBin !== undefined) return devSwitches.agyBin === '' ? undefined : devSwitches.agyBin;
  const onPath = which('agy');
  if (onPath !== undefined) return onPath;
  if (existsSync('/usr/local/bin/agy')) return '/usr/local/bin/agy';
  return undefined;
}

export async function probeAcpConnection(timeoutMs = 15_000): Promise<AgentConnection> {
  const bin = agyBin();
  if (bin === undefined) return { status: 'cli_missing', harness: 'antigravity', detail: 'agy CLI not found' };

  const peer = new StdioRpc(bin, ['acp', '--stdio'], { env: userEnvSync() ?? process.env, deadlineMs: timeoutMs });
  try {
    const result = (await peer.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'onlook-studio', version: '1.0.0' },
    })) as { agentInfo?: { name?: string; version?: string } };
    logger.info('antigravity acp reachable', { name: result.agentInfo?.name, version: result.agentInfo?.version });
    return { status: 'ok', harness: 'antigravity' };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn('antigravity acp unavailable', { error: message });
    return {
      status: message.includes('could not start') ? 'cli_missing' : 'error',
      harness: 'antigravity',
      detail: message,
    };
  } finally {
    peer.close();
  }
}

export function createAcpSession(options: Omit<AcpSessionOptions, 'bin'>): AgentBackend {
  const bin = agyBin();
  return new AcpSession({ ...options, bin: bin ?? 'agy' });
}
