import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, win32 } from 'node:path';
import type { AgentConnection } from '@studio/events';
import { devSwitches } from '../../env/dev-switches.js';
import { pathExecutable } from '../../env/executable.js';
import { executableName, hostPlatform, isMac, isWindows } from '../../env/platform.js';
import { mergeEnv, userEnv, userEnvSync, type Env } from '../../env/shell-env.js';
import { withCurrentWindowsPath } from '../../env/windows-path.js';
import { log } from '../../log/index.js';
import type { AgentBackend } from '../backend.js';
import { StdioRpc } from './rpc.js';
import { AcpSession, type AcpSessionOptions } from './session.js';

const logger = log('agent-host');

function envValue(env: Env, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const direct = env[key];
    if (direct !== undefined && direct !== '') return direct;
    const upper = key.toUpperCase();
    const match = Object.keys(env).find((name) => name.toUpperCase() === upper);
    if (match !== undefined && env[match] !== undefined && env[match] !== '') return env[match];
  }
  return undefined;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export function agyCandidates(
  platform: NodeJS.Platform = hostPlatform(),
  home: string = homedir(),
  env: Env = {},
): string[] {
  if (isWindows(platform)) {
    const localAppData = envValue(env, 'LOCALAPPDATA') ?? win32.join(home, 'AppData', 'Local');
    const appData = envValue(env, 'APPDATA') ?? win32.join(home, 'AppData', 'Roaming');
    const programFiles = envValue(env, 'ProgramFiles', 'PROGRAMFILES') ?? 'C:\\Program Files';
    return [
      win32.join(localAppData, 'agy', 'bin', 'agy.exe'),
      win32.join(localAppData, 'agy', 'bin', 'agy.cmd'),
      win32.join(localAppData, 'Programs', 'Antigravity', 'bin', 'agy.exe'),
      win32.join(localAppData, 'Programs', 'Antigravity', 'bin', 'agy.cmd'),
      win32.join(localAppData, 'Programs', 'Antigravity', 'resources', 'app', 'bin', 'agy.cmd'),
      win32.join(localAppData, 'Programs', 'Antigravity', 'resources', 'app', 'bin', 'agy.exe'),
      win32.join(appData, 'npm', 'agy.cmd'),
      win32.join(home, '.local', 'bin', 'agy.exe'),
      win32.join(home, '.local', 'bin', 'agy.cmd'),
      win32.join(home, 'scoop', 'shims', 'agy.exe'),
      win32.join(home, 'scoop', 'shims', 'agy.cmd'),
      win32.join(programFiles, 'Antigravity', 'bin', 'agy.exe'),
      win32.join(programFiles, 'Antigravity', 'bin', 'agy.cmd'),
    ];
  }
  if (isMac(platform)) {
    return [
      '/opt/homebrew/bin/agy',
      '/usr/local/bin/agy',
      join(home, '.local', 'bin', 'agy'),
      join(home, '.antigravity', 'antigravity', 'bin', 'agy'),
      join(home, '.antigravity', 'bin', 'agy'),
      '/Applications/Antigravity.app/Contents/Resources/app/bin/agy',
      join(home, 'Applications', 'Antigravity.app', 'Contents', 'Resources', 'app', 'bin', 'agy'),
    ];
  }
  return [
    '/usr/local/bin/agy',
    '/usr/bin/agy',
    join(home, '.local', 'bin', 'agy'),
    join(home, '.antigravity', 'bin', 'agy'),
  ];
}

export interface ResolveAgyOptions {
  env?: Env;
  platform?: NodeJS.Platform;
  home?: string;
  override?: string;
  exists?: (path: string) => boolean;
  findOnPath?: (bin: string, env: Env, platform: NodeJS.Platform) => string | undefined;
}

export function resolveAgyBin(options: ResolveAgyOptions = {}): string | undefined {
  const override = options.override ?? devSwitches.agyBin;
  if (override !== undefined) return override === '' ? undefined : override;
  const platform = options.platform ?? hostPlatform();
  const env = mergeEnv(options.env ?? userEnvSync() ?? process.env);
  const home = options.home ?? homedir();
  const findOnPath = options.findOnPath ?? pathExecutable;
  const onPath = findOnPath('agy', env, platform);
  if (onPath !== undefined) return onPath;
  const exists = options.exists ?? isFile;
  return agyCandidates(platform, home, env).find((candidate) => exists(candidate));
}

export function agyBin(env?: Env): string | undefined {
  return resolveAgyBin({ env: mergeEnv(env ?? userEnvSync() ?? process.env) });
}

export async function probeAcpConnection(timeoutMs = 15_000): Promise<AgentConnection> {
  const base = await userEnv();
  const env = isWindows() ? await withCurrentWindowsPath(base) : base;
  const bin = agyBin(env);
  if (bin === undefined) return { status: 'cli_missing', harness: 'antigravity', detail: 'agy CLI not found' };

  const peer = new StdioRpc(bin, ['acp', '--stdio'], { env, deadlineMs: timeoutMs });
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
  return new AcpSession({ ...options, bin: bin ?? executableName('agy') });
}
