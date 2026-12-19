import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, win32 } from 'node:path';
import {
  antigravityCommandsFor,
  IPC_EMIT,
  IPC_INVOKE,
  type AgentConnection,
  type AgentConnectionStatus,
  type AntigravitySetupState,
} from '@studio/events';
import { devSwitches } from '../../env/dev-switches.js';
import { pathExecutable } from '../../env/executable.js';
import { executableName, hostPlatform, isMac, isWindows } from '../../env/platform.js';
import { mergeEnv, runtimeEnvSync, userEnv, type Env } from '../../env/shell-env.js';
import { withCurrentWindowsPath } from '../../env/windows-path.js';
import { handle } from '../../ipc/bridge.js';
import { log } from '../../log/index.js';
import { broadcastToRenderers } from '../../tabs/broadcast.js';
import { StdioRpc } from './rpc.js';
import {
  AcpSession,
  isAntigravityAuthFailure,
  isAntigravityMissingFailure,
  type AcpSessionOptions,
} from './session.js';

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
  const env = mergeEnv(options.env ?? runtimeEnvSync());
  const home = options.home ?? homedir();
  const findOnPath = options.findOnPath ?? pathExecutable;
  const onPath = findOnPath('agy', env, platform);
  if (onPath !== undefined) return onPath;
  const exists = options.exists ?? isFile;
  return agyCandidates(platform, home, env).find((candidate) => exists(candidate));
}

export function agyBin(env?: Env): string | undefined {
  return resolveAgyBin({ env: mergeEnv(env ?? runtimeEnvSync()) });
}

export async function probeAcpConnection(
  timeoutMs = 15_000,
  cwd: string = homedir(),
  signal?: AbortSignal,
): Promise<AgentConnection> {
  if (signal?.aborted) return { status: 'unknown', harness: 'antigravity' };
  const pinned = devSwitches.agentProbe;
  if (pinned) {
    const allowed: readonly AgentConnectionStatus[] = ['unknown', 'ok', 'cli_missing', 'unauthenticated', 'error'];
    const status = allowed.find((candidate) => candidate === pinned);
    if (!status) {
      throw new Error(
        `STUDIO_AGENT_PROBE="${pinned}" is not an AgentConnectionStatus. Expected one of: ${allowed.join(', ')}.`,
      );
    }
    return { status, harness: 'antigravity', detail: 'pinned by STUDIO_AGENT_PROBE' };
  }
  const base = await userEnv();
  const env = isWindows() ? await withCurrentWindowsPath(base) : base;
  if (signal?.aborted) return { status: 'unknown', harness: 'antigravity' };
  const bin = agyBin(env);
  if (bin === undefined) return { status: 'cli_missing', harness: 'antigravity', detail: 'agy CLI not found' };

  const stderrLines: string[] = [];
  const peer = new StdioRpc(
    bin,
    ['acp', '--stdio'],
    { cwd, env, deadlineMs: timeoutMs },
    {
      onStderr: (text) => {
        if (stderrLines.length < 16) stderrLines.push(text.slice(0, 500));
      },
    },
  );
  const onAbort = (): void => {
    void peer.close();
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    if (signal?.aborted) return { status: 'unknown', harness: 'antigravity' };
    const result = (await peer.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'seaotter', version: '2.0.0' },
    })) as { agentInfo?: { name?: string; version?: string } };
    // Verify authentication via session/new: an unauthenticated agy CLI answers initialize
    // and only rejects session/new with JSON-RPC -32000 Authentication required.
    await peer.request('session/new', { cwd, mcpServers: [] });
    logger.info('antigravity acp reachable', { name: result.agentInfo?.name, version: result.agentInfo?.version });
    return { status: 'ok', harness: 'antigravity' };
  } catch (error) {
    if (signal?.aborted) return { status: 'unknown', harness: 'antigravity' };
    const message = error instanceof Error ? error.message : String(error);
    const combined = [message, ...stderrLines].join('\n');
    logger.warn('antigravity acp unavailable', { error: message });
    const status = isAntigravityMissingFailure(combined)
      ? 'cli_missing'
      : isAntigravityAuthFailure(combined)
        ? 'unauthenticated'
        : 'error';
    return {
      status,
      harness: 'antigravity',
      detail: message,
    };
  } finally {
    signal?.removeEventListener('abort', onAbort);
    await peer.close();
  }
}

let heldAntigravitySetup: AntigravitySetupState = {
  status: 'idle',
  ...antigravityCommandsFor(hostPlatform()),
};
let inFlightAntigravityCheck: Promise<AntigravitySetupState> | null = null;
let registeredAntigravityOnState: ((state: AntigravitySetupState) => void) | undefined;

function publishAntigravitySetup(
  next: AntigravitySetupState,
  onState?: (state: AntigravitySetupState) => void,
): AntigravitySetupState {
  heldAntigravitySetup = next;
  const primary = onState ?? registeredAntigravityOnState;
  primary?.(next);
  if (onState !== undefined && registeredAntigravityOnState !== undefined && onState !== registeredAntigravityOnState) {
    registeredAntigravityOnState(next);
  }
  broadcastToRenderers(IPC_EMIT.antigravityState, next);
  return next;
}

export async function checkAntigravitySetup(
  opts: { fresh?: boolean } = {},
  onState?: (state: AntigravitySetupState) => void,
): Promise<AntigravitySetupState> {
  if (!opts.fresh && heldAntigravitySetup.status !== 'idle' && heldAntigravitySetup.status !== 'checking') {
    return heldAntigravitySetup;
  }
  if (inFlightAntigravityCheck !== null) return inFlightAntigravityCheck;

  const commands = antigravityCommandsFor(hostPlatform());
  publishAntigravitySetup({ status: 'checking', ...commands }, onState);

  inFlightAntigravityCheck = probeAcpConnection()
    .then((verdict): AntigravitySetupState => {
      const status =
        verdict.status === 'ok'
          ? 'ready'
          : verdict.status === 'cli_missing'
            ? 'cli_missing'
            : verdict.status === 'unauthenticated'
              ? 'unauthenticated'
              : 'error';
      return publishAntigravitySetup(
        {
          status,
          ...(verdict.detail === undefined ? {} : { detail: verdict.detail }),
          ...commands,
        },
        onState,
      );
    })
    .catch((error: unknown): AntigravitySetupState =>
      publishAntigravitySetup(
        {
          status: 'error',
          detail: error instanceof Error ? error.message : String(error),
          ...commands,
        },
        onState,
      ),
    )
    .finally(() => {
      inFlightAntigravityCheck = null;
    });

  return inFlightAntigravityCheck;
}

export function registerAntigravityHost(opts?: { onState?: (state: AntigravitySetupState) => void }): void {
  registeredAntigravityOnState = opts?.onState;
  handle(IPC_INVOKE.antigravityStatus, (_event, req) => checkAntigravitySetup(req ?? {}, opts?.onState));
}

export function createAcpSession(options: Omit<AcpSessionOptions, 'bin'>): AcpSession {
  const bin = agyBin();
  return new AcpSession({
    ...options,
    permissionMode: options.permissionMode ?? 'acceptEdits',
    bin: bin ?? executableName('agy'),
    resolveBin: (env) => agyBin(env),
  });
}
