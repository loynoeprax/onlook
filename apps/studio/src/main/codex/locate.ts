import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { checkHealth, resolveCodex } from '../agent-host/appserver/resolve.js';
import { devSwitches } from '../env/dev-switches.js';
import { userEnvSync } from '../env/shell-env.js';
import { codexInstallRoot } from './paths.js';

/** Locate a healthy system-installed Codex binary when no cache override is active. */
export function systemCodexRoot(): string | undefined {
  if (devSwitches.codexCacheRoot !== undefined) return undefined;
  const candidates: string[] = [];
  try {
    const found = execFileSync('which', ['codex'], {
      encoding: 'utf8',
      env: userEnvSync() ?? process.env,
    }).trim();
    if (found) candidates.push(found);
  } catch {
    // Ignore PATH lookup failure
  }
  candidates.push(join(homedir(), '.local', 'bin', 'codex'));

  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    try {
      const real = realpathSync(candidate);
      const dir = dirname(real);
      if (checkHealth(resolveCodex(dir), dir).ok) return dir;
    } catch {
      // Ignore unreadable or broken symlink
    }
  }
  return undefined;
}

/** Prefer explicit override, then a healthy managed install, then a healthy system install (Linux). */
export function detectedCodexRoot(): string {
  if (devSwitches.codexRoot !== undefined) return devSwitches.codexRoot;
  const managed = codexInstallRoot();
  if (checkHealth(resolveCodex(managed), managed).ok) return managed;
  return systemCodexRoot() ?? managed;
}
