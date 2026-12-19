import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, posix, win32 } from 'node:path';
import { checkHealth, resolveCodex } from '../agent-host/appserver/resolve.js';
import { devSwitches } from '../env/dev-switches.js';
import { pathExecutable } from '../env/executable.js';
import { hostPlatform, isMac, isWindows } from '../env/platform.js';
import { mergeEnv, runtimeEnvSync, type Env } from '../env/shell-env.js';
import { npmShim } from '../env/windows.js';
import { codexInstallRoot } from './paths.js';

const VENDOR_TRIPLES: ReadonlyArray<{ packageSuffix: string; triple: string }> = [
  { packageSuffix: 'darwin-arm64', triple: 'aarch64-apple-darwin' },
  { packageSuffix: 'darwin-x64', triple: 'x86_64-apple-darwin' },
  { packageSuffix: 'linux-x64', triple: 'x86_64-unknown-linux-musl' },
  { packageSuffix: 'linux-arm64', triple: 'aarch64-unknown-linux-musl' },
  { packageSuffix: 'win32-x64', triple: 'x86_64-pc-windows-msvc' },
  { packageSuffix: 'win32-arm64', triple: 'aarch64-pc-windows-msvc' },
];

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

export function codexCandidates(
  platform: NodeJS.Platform = hostPlatform(),
  home: string = homedir(),
  env: Env = {},
): string[] {
  if (isWindows(platform)) {
    const localAppData = envValue(env, 'LOCALAPPDATA') ?? win32.join(home, 'AppData', 'Local');
    const appData = envValue(env, 'APPDATA') ?? win32.join(home, 'AppData', 'Roaming');
    const codexHome = envValue(env, 'CODEX_HOME') ?? win32.join(home, '.codex');
    return [
      win32.join(localAppData, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe'),
      win32.join(codexHome, 'packages', 'standalone', 'current', 'bin', 'codex.exe'),
      win32.join(appData, 'npm', 'codex.cmd'),
      win32.join(localAppData, 'Microsoft', 'WinGet', 'Links', 'codex.exe'),
      win32.join(home, 'scoop', 'shims', 'codex.exe'),
      win32.join(home, '.local', 'bin', 'codex.exe'),
    ];
  }
  if (isMac(platform)) {
    return [
      '/opt/homebrew/bin/codex',
      '/usr/local/bin/codex',
      '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex',
      join(home, 'Applications', 'ChatGPT.app', 'Contents', 'Resources', 'codex-cli', 'bin', 'codex'),
      join(home, '.local', 'bin', 'codex'),
      join(home, '.npm-global', 'bin', 'codex'),
      join(home, '.bun', 'bin', 'codex'),
    ];
  }
  return [
    '/usr/local/bin/codex',
    '/usr/bin/codex',
    join(home, '.local', 'bin', 'codex'),
    join(home, '.npm-global', 'bin', 'codex'),
    join(home, '.bun', 'bin', 'codex'),
  ];
}

function vendorCandidateDirs(
  scriptPath: string,
  platform: NodeJS.Platform,
  arch: string,
): string[] {
  const pathMod = isWindows(platform) ? win32 : posix;
  const normalized = scriptPath.replaceAll('\\', '/');
  const marker = '/node_modules/@openai/codex/';
  const index = normalized.toLowerCase().indexOf(marker);
  const dirs: string[] = [];
  const preferredSuffix = `${platform}-${arch}`;
  const ordered = [
    ...VENDOR_TRIPLES.filter((entry) => entry.packageSuffix === preferredSuffix),
    ...VENDOR_TRIPLES.filter((entry) => entry.packageSuffix.startsWith(`${platform}-`) && entry.packageSuffix !== preferredSuffix),
  ];

  const roots: string[] = [];
  if (index >= 0) {
    const scopeDir = scriptPath.slice(0, index + '/node_modules/@openai/'.length);
    for (const entry of ordered) {
      roots.push(pathMod.join(scopeDir, `codex-${entry.packageSuffix}`));
    }
  } else {
    const base = pathMod.dirname(scriptPath);
    for (const entry of ordered) {
      roots.push(pathMod.join(base, 'node_modules', '@openai', `codex-${entry.packageSuffix}`));
      roots.push(pathMod.join(base, '..', 'node_modules', '@openai', `codex-${entry.packageSuffix}`));
    }
  }

  for (const root of roots) {
    for (const entry of ordered) {
      if (!root.toLowerCase().endsWith(`codex-${entry.packageSuffix}`)) continue;
      dirs.push(pathMod.join(root, 'vendor', entry.triple, 'bin'));
      dirs.push(pathMod.join(root, 'vendor', entry.triple, 'codex'));
      dirs.push(root);
    }
  }
  return dirs;
}

export interface ResolveHealthyCodexDeps {
  exists?: (path: string) => boolean;
  readText?: (path: string) => string;
  realpath?: (path: string) => string;
  isHealthy?: (dir: string) => boolean;
}

function defaultIsHealthy(dir: string): boolean {
  return checkHealth(resolveCodex(dir), dir).ok;
}

/** Resolve a candidate Codex CLI binary or npm shim to its healthy vendor directory. */
export function resolveHealthyCodexDir(
  candidate: string,
  platform: NodeJS.Platform = hostPlatform(),
  arch: string = process.arch,
  deps: ResolveHealthyCodexDeps = {},
): string | undefined {
  const exists = deps.exists ?? existsSync;
  const readText = deps.readText ?? ((path: string) => readFileSync(path, 'utf8'));
  const realpath = deps.realpath ?? realpathSync;
  const isHealthy = deps.isHealthy ?? defaultIsHealthy;
  const pathDir = isWindows(platform) ? win32.dirname : dirname;

  if (!exists(candidate)) return undefined;

  if (isWindows(platform) && /\.(cmd|bat)$/i.test(candidate)) {
    let text = '';
    try {
      text = readText(candidate);
    } catch {
      return undefined;
    }
    const shim = npmShim(text, candidate);
    const resolveShimPath = (target: string): string =>
      /^[a-zA-Z]:[\\/]|^\\\\/.test(target)
        ? target
        : win32.join(win32.dirname(candidate), ...target.split(/[\\/]/));
    if (shim?.kind === 'native') {
      try {
        const dir = pathDir(realpath(resolveShimPath(shim.exe)));
        return isHealthy(dir) ? dir : undefined;
      } catch {
        return undefined;
      }
    }
    if (shim?.kind === 'script') {
      const dirs = vendorCandidateDirs(resolveShimPath(shim.script), platform, arch);
      return dirs.find((dir) => exists(dir) && isHealthy(dir));
    }
    return undefined;
  }

  let real: string;
  try {
    real = realpath(candidate);
  } catch {
    return undefined;
  }
  const directDir = pathDir(real);
  if (isHealthy(directDir)) return directDir;

  if (/\.(m|c)?js$/i.test(real) || real.toLowerCase().replaceAll('\\', '/').includes('/node_modules/@openai/codex/')) {
    const dirs = vendorCandidateDirs(real, platform, arch);
    return dirs.find((dir) => exists(dir) && isHealthy(dir));
  }
  return undefined;
}

/** Locate a healthy system-installed Codex binary when no cache override is active. */
function systemCodexRoot(env?: Env): string | undefined {
  if (devSwitches.codexCacheRoot !== undefined || devSwitches.stateRoot !== undefined) return undefined;
  const platform = hostPlatform();
  const resolvedEnv = mergeEnv(env ?? runtimeEnvSync());
  const candidates: string[] = [];
  const onPath = pathExecutable('codex', resolvedEnv, platform);
  if (onPath !== undefined) candidates.push(onPath);
  for (const candidate of codexCandidates(platform, homedir(), resolvedEnv)) {
    if (!candidates.includes(candidate)) candidates.push(candidate);
  }

  for (const candidate of candidates) {
    const dir = resolveHealthyCodexDir(candidate, platform, process.arch);
    if (dir !== undefined) return dir;
  }
  return undefined;
}

/** Prefer explicit override, then a healthy managed install, then a healthy system install. */
export function detectedCodexRoot(env?: Env): string {
  if (devSwitches.codexRoot !== undefined) return devSwitches.codexRoot;
  const managed = codexInstallRoot();
  if (checkHealth(resolveCodex(managed), managed).ok) return managed;
  return systemCodexRoot(env) ?? managed;
}
