import { exec, execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  DEFAULT_DEV_PORT,
  type BranchSwitchRequest,
  type BranchSwitchResult,
  type CheckpointCreateResult,
  type CheckpointRevertRequest,
  type CheckpointRevertResult,
  type CreateGithubRepoRequest,
  type CreateGithubRepoResult,
  type DiffGuardFile,
  type DiffGuardReport,
  type GitBranchInfo,
  type ProjectSetupDefinition,
  type RepoImportCustomRequest,
  type RepoImportCustomResult,
  type RepoInspectResult,
  type TurnCheckpoint,
  type VerifyRunRequest,
  type VerifyRunResult,
  type WorkbenchCommitRequest,
  type WorkbenchCommitResult,
  type WorkbenchFileDiffRequest,
  type WorkbenchFileDiffResult,
  type WorkspaceCreated,
} from '@studio/events';
import { runtimeEnvSync, type Env } from '../env/shell-env.js';
import { withCurrentWindowsPath } from '../env/windows-path.js';
import { projectSetupService } from '../project-setup/service.js';
import {
  addWorktree,
  branchExists,
  defaultRemote,
  remoteUrl,
  repoRoot,
} from '../workspace/git.js';
import { generateWorkspaceName, repoIdentityFromRemoteUrl, repoNameFromRemoteUrl } from '../workspace/naming.js';
import { nameUnnamedWorkspace, registeredProject, rememberProject, workspacePathFor } from '../workspace/store.js';
import { broadcastWorkspacesChanged } from '../workspace/workspaces-changed.js';
import {
  defaultProfileFor,
  findCheckpoint,
  findWorkbenchProfile,
  getWorkbenchProfile,
  hasWorkbenchProfile,
  listCheckpoints,
  pushCheckpoint,
  saveWorkbenchProfile,
  updateCheckpointTurnId,
} from './store.js';

const execFileAsync = promisify(execFile);
const execAsync = promisify(exec);

const PROTECTED_PATTERNS: readonly RegExp[] = [
  /(^|\/)(App|main|index)\.(tsx?|jsx?|html?)$/i,
  /(^|\/)(routes?|router)\.(tsx?|jsx?)$/i,
  /(^|\/)(auth|permission|tenant|security)[^/]*\.(tsx?|jsx?)$/i,
  /(^|\/)api\/[^/]+\.(tsx?|jsx?)$/i,
  /(^|\/)(package\.json|pnpm-lock\.yaml|bun\.lock|tsconfig(\.[^.]+)?\.json|vite\.config\.[^/]+)$/i,
];

function isSpecArtifactPath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/');
  return normalized.startsWith('.onlook/specs/');
}

function isProtectedPath(filePath: string): boolean {
  if (isSpecArtifactPath(filePath)) return false;
  const normalized = filePath.replace(/\\/g, '/');
  return PROTECTED_PATTERNS.some((pattern) => pattern.test(normalized));
}

const GIT_SAFE_ARGS = [
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'protocol.ext.allow=never',
] as const;

async function resolveCommandEnv(extraEnv?: Record<string, string>): Promise<Env> {
  const base = runtimeEnvSync();
  const resolved = process.platform === 'win32' ? await withCurrentWindowsPath(base) : base;
  return {
    ...resolved,
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
    ...extraEnv,
  };
}

function expandTilde(rawPath: string): string {
  if (/^~(?=$|[\\/])/.test(rawPath)) {
    const rest = rawPath.slice(1).replace(/^[\\/]+/, '');
    return rest ? join(homedir(), rest) : homedir();
  }
  return rawPath;
}

function isStrictlyInside(parentDir: string, targetPath: string): boolean {
  const resolvedRoot = resolve(parentDir);
  const resolvedTarget = resolve(targetPath);
  const rel = relative(resolvedRoot, resolvedTarget);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

function parseExplicitPort(command: string): number | undefined {
  const patterns = [
    /--port(?:=|\s+)(\d{2,5})\b/i,
    /(?:^|\s)-p(?:\s+|)(\d{2,5})\b/,
    /\bPORT=(\d{2,5})\b/,
    /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0):(\d{2,5})\b/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(command);
    if (match?.[1]) {
      const port = Number.parseInt(match[1], 10);
      if (Number.isInteger(port) && port >= 1 && port <= 65535) return port;
    }
  }
  return undefined;
}

function inferDevPort(cwd: string, devCommand: string): number {
  const explicit = parseExplicitPort(devCommand);
  if (explicit !== undefined) return explicit;

  const pkgPath = join(cwd, 'package.json');
  if (existsSync(pkgPath)) {
    try {
      const raw = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
        scripts?: Record<string, string>;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const scripts = raw.scripts ?? {};
      const scriptText = `${scripts.dev ?? ''} ${scripts.start ?? ''}`;
      const scriptPort = parseExplicitPort(scriptText);
      if (scriptPort !== undefined) return scriptPort;
      const deps = { ...raw.dependencies, ...raw.devDependencies };
      if ('vite' in deps || 'astro' in deps || /\bvite\b/i.test(scriptText) || scriptText.includes('server.mjs')) {
        return 5173;
      }
      if ('@angular/core' in deps || /\bng\s+serve\b/i.test(scriptText)) return 4200;
    } catch {
      // Ignore malformed package.json when inferring fallback port.
    }
  }
  if (
    existsSync(join(cwd, 'server.mjs')) ||
    existsSync(join(cwd, 'vite.config.ts')) ||
    existsSync(join(cwd, 'vite.config.js')) ||
    existsSync(join(cwd, 'vite.config.mjs'))
  ) {
    return 5173;
  }
  return DEFAULT_DEV_PORT;
}

export function syncDevCommandToProjectSetup(cwd: string, devCommand: string, changed = true): void {
  const trimmed = devCommand.trim();
  if (!trimmed) return;
  let service: ReturnType<typeof projectSetupService>;
  try {
    service = projectSetupService();
  } catch {
    return;
  }
  try {
    const current = service.read(cwd);
    const saved = current.saved;
    if (saved === null) {
      const definition: ProjectSetupDefinition = {
        prepare: '',
        install: { script: '', inputs: [], outputs: [] },
        servers: [{ id: 'web', cwd: '.', start: trimmed, port: inferDevPort(cwd, trimmed) }],
      };
      service.save(cwd, definition, null);
      return;
    }
    if (!changed) return;

    const existingServers = saved.definition.servers;
    const targetIdx = Math.max(0, existingServers.findIndex((srv) => srv.cwd === '.'));
    const existingServer = existingServers[targetIdx];
    if (!existingServer) return;

    const otherPorts = new Set(existingServers.filter((_, idx) => idx !== targetIdx).map((srv) => srv.port));
    const explicitPort = parseExplicitPort(trimmed);
    const nextPort = explicitPort !== undefined && !otherPorts.has(explicitPort)
      ? explicitPort
      : existingServer.port;

    if (existingServer.start === trimmed && existingServer.port === nextPort) return;

    const nextServers = existingServers.map((srv, idx) =>
      idx === targetIdx ? { ...srv, start: trimmed, port: nextPort } : srv,
    );
    const nextDefinition: ProjectSetupDefinition = {
      prepare: saved.definition.prepare,
      install: saved.definition.install,
      servers: nextServers,
    };
    service.save(cwd, nextDefinition, saved.revision);
  } catch {
    // Non-fatal: workbench profile remains saved even if project-setup rejects path/revision.
  }
}

async function execGit(
  cwd: string,
  args: string[],
  timeoutMs = 20_000,
  extraEnv?: Record<string, string>,
  signal?: AbortSignal,
): Promise<{ ok: boolean; stdout: string; stderr: string; rawStdout: string }> {
  if (signal?.aborted) {
    return { ok: false, stdout: '', stderr: 'Git command aborted', rawStdout: '' };
  }
  try {
    const env = await resolveCommandEnv(extraEnv);
    const { stdout, stderr } = await execFileAsync('git', [...GIT_SAFE_ARGS, ...args], {
      cwd,
      env,
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
      ...(signal ? { signal } : {}),
    });
    return { ok: true, stdout: stdout.trim(), stderr: stderr.trim(), rawStdout: stdout };
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string; message?: string; name?: string };
    const message = signal?.aborted || err.name === 'AbortError' ? 'Git command aborted' : (err.stderr ?? err.message ?? 'Git command failed');
    return {
      ok: false,
      stdout: (err.stdout ?? '').trim(),
      stderr: message.trim(),
      rawStdout: err.stdout ?? '',
    };
  }
}

const runGit = execGit;

function detectPackageCommands(dir: string): { devCommand: string; verifyCommand: string } {
  const pkgPath = join(dir, 'package.json');
  const pm = existsSync(join(dir, 'bun.lock')) || existsSync(join(dir, 'bun.lockb'))
    ? 'bun'
    : existsSync(join(dir, 'pnpm-lock.yaml'))
      ? 'pnpm'
      : existsSync(join(dir, 'yarn.lock'))
        ? 'yarn'
        : 'npm';
  const runPrefix = `${pm} run`;

  if (!existsSync(pkgPath)) {
    return { devCommand: '', verifyCommand: '' };
  }
  try {
    const parsed = JSON.parse(readFileSync(pkgPath, 'utf8')) as { scripts?: Record<string, string> };
    const scripts = parsed.scripts ?? {};
    const devScript = scripts.dev ? `${runPrefix} dev` : scripts.start ? `${runPrefix} start` : '';
    const verifyScript = scripts.typecheck
      ? `${runPrefix} typecheck`
      : scripts['check:types']
        ? `${runPrefix} check:types`
        : scripts.build
          ? `${runPrefix} build`
          : 'npx tsc --noEmit';
    return { devCommand: devScript, verifyCommand: verifyScript };
  } catch {
    return { devCommand: '', verifyCommand: '' };
  }
}

function detectDesignSpec(dir: string): string | undefined {
  const candidates = [
    join(dir, 'DESIGN.md'),
    join(dir, '.stitch', 'DESIGN.md'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

async function readGitBranchInfo(
  dir: string,
  worktreeMode: 'in-place' | 'worktree' = 'in-place',
): Promise<GitBranchInfo> {
  const head = await runGit(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const current = head.ok && head.stdout !== 'HEAD' ? head.stdout : 'main';
  const localRes = await runGit(dir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']);
  const remoteRes = await runGit(dir, ['for-each-ref', '--format=%(refname:short)', 'refs/remotes']);
  const statusRes = await runGit(dir, ['status', '--porcelain']);

  const local = localRes.ok && localRes.stdout ? localRes.stdout.split('\n').filter(Boolean) : [current];
  const remote = remoteRes.ok && remoteRes.stdout
    ? remoteRes.stdout
        .split('\n')
        .filter((line) => Boolean(line) && !line.endsWith('/HEAD'))
    : [];
  const dirtyLines = statusRes.ok && statusRes.stdout ? statusRes.stdout.split('\n').filter(Boolean) : [];

  return {
    current,
    local,
    remote,
    isDirty: dirtyLines.length > 0,
    changedCount: dirtyLines.length,
    worktreeMode,
  };
}

export async function inspectRepository(pathOrUrl: string): Promise<RepoInspectResult> {
  const trimmed = pathOrUrl.trim();
  if (!trimmed) return { ok: false, error: 'Please enter a local repository path or Git URL.' };
  if (trimmed.startsWith('-')) return { ok: false, error: 'Invalid repository path or URL.' };

  const isUrl = /^(https?:\/\/|git@|ssh:\/\/)/i.test(trimmed);
  if (isUrl) {
    const lsRemote = await runGit(homedir(), ['ls-remote', '--heads', '--', trimmed], 25_000);
    if (!lsRemote.ok) {
      return { ok: false, error: `Unable to reach remote repository: ${lsRemote.stderr || 'check network and Git credentials'}` };
    }
    const remoteBranches = lsRemote.stdout
      .split('\n')
      .map((line) => line.split('\t')[1]?.replace(/^refs\/heads\//, '') ?? '')
      .filter(Boolean);
    const defaultBranch = remoteBranches.includes('main')
      ? 'main'
      : remoteBranches.includes('master')
        ? 'master'
        : remoteBranches[0] ?? 'main';
    const repoName = repoNameFromRemoteUrl(trimmed) ?? (basename(trimmed).replace(/\.git$/i, '') || 'repository');
    const detectedDesignSpec = detectDesignSpec(homedir());
    return {
      ok: true,
      repoRoot: trimmed,
      repoName,
      isGitRepo: true,
      branches: {
        current: defaultBranch,
        local: remoteBranches.length > 0 ? remoteBranches : [defaultBranch],
        remote: remoteBranches.map((branch) => `origin/${branch}`),
        isDirty: false,
        changedCount: 0,
        worktreeMode: 'in-place',
      },
      suggestedDevCommand: 'pnpm dev',
      suggestedVerifyCommand: 'pnpm tsc --noEmit',
      ...(detectedDesignSpec ? { detectedDesignSpec } : {}),
    };
  }

  const expanded = resolve(expandTilde(trimmed));
  if (!existsSync(expanded)) {
    return { ok: false, error: `Directory not found: ${expanded}` };
  }
  const stat = statSync(expanded);
  if (!stat.isDirectory()) {
    return { ok: false, error: `Path is not a directory: ${expanded}` };
  }

  const root = await repoRoot(expanded);
  const effectiveRoot = root ?? expanded;
  const isGitRepo = root !== undefined;
  const branches = isGitRepo
    ? await readGitBranchInfo(effectiveRoot, 'in-place')
    : { current: 'main', local: ['main'], remote: [], isDirty: false, changedCount: 0, worktreeMode: 'in-place' as const };
  const commands = detectPackageCommands(expanded);
  const detectedDesignSpec = detectDesignSpec(expanded) ?? detectDesignSpec(effectiveRoot);

  return {
    ok: true,
    repoRoot: expanded,
    repoName: basename(expanded),
    isGitRepo,
    branches,
    suggestedDevCommand: commands.devCommand,
    suggestedVerifyCommand: commands.verifyCommand,
    ...(detectedDesignSpec ? { detectedDesignSpec } : {}),
  };
}

export async function importCustomRepository(request: RepoImportCustomRequest): Promise<RepoImportCustomResult> {
  const trimmed = request.pathOrUrl.trim();
  if (!trimmed) return { ok: false, error: 'Repository path or URL cannot be empty.' };
  if (trimmed.startsWith('-')) return { ok: false, error: 'Invalid repository path or URL.' };

  let validatedBranch: string | undefined;
  if (request.branch.trim()) {
    const branchCheck = validateGitBranchName(request.branch);
    if (!branchCheck.ok) {
      return { ok: false, error: branchCheck.error };
    }
    validatedBranch = branchCheck.branch;
  }

  let targetDir: string;
  if (request.source === 'git-url') {
    if (!/^(https?:\/\/|git@|ssh:\/\/)/i.test(trimmed)) {
      return { ok: false, error: 'Invalid Git repository URL. Use https://, http://, ssh://, or git@host:owner/repo.' };
    }
    const rawName = (repoNameFromRemoteUrl(trimmed) ?? (basename(trimmed).replace(/\.git$/i, '') || 'repository'))
      .replace(/[?#].*$/, '')
      .replace(/[^A-Za-z0-9._-]+/g, '-')
      .replace(/^\.+/, '');
    const repoName = rawName && rawName !== '.' && rawName !== '..' ? rawName : 'repository';
    const parentDir = request.cloneDir?.trim()
      ? resolve(expandTilde(request.cloneDir.trim()))
      : join(homedir(), 'Projects');
    mkdirSync(parentDir, { recursive: true });
    targetDir = resolve(parentDir, repoName);
    if (!isStrictlyInside(parentDir, targetDir)) {
      return { ok: false, error: `Invalid clone target directory derived from URL: ${repoName}` };
    }
    if (!existsSync(targetDir)) {
      const cloneArgs = ['clone'];
      if (validatedBranch) cloneArgs.push('-b', validatedBranch);
      cloneArgs.push('--', trimmed, targetDir);
      const cloned = await runGit(parentDir, cloneArgs, 120_000);
      if (!cloned.ok) {
        return { ok: false, error: `Failed to clone repository: ${cloned.stderr}` };
      }
    } else {
      const existingRoot = await repoRoot(targetDir);
      const existingRemote = existingRoot ? await defaultRemote(existingRoot) : undefined;
      const existingUrl = existingRoot && existingRemote ? await remoteUrl(existingRoot, existingRemote) : undefined;
      if (
        !existingRoot ||
        !existingUrl ||
        repoIdentityFromRemoteUrl(existingUrl) !== repoIdentityFromRemoteUrl(trimmed)
      ) {
        return {
          ok: false,
          error: `Target folder "${targetDir}" already exists and does not match ${trimmed}. Choose another parent directory or remove the existing folder.`,
        };
      }
    }
  } else {
    targetDir = resolve(expandTilde(trimmed));
    if (!existsSync(targetDir)) {
      return { ok: false, error: `Local directory not found: ${targetDir}` };
    }
  }

  const detectedRoot = await repoRoot(targetDir);
  const gitRoot = detectedRoot ?? targetDir;
  const remote = detectedRoot ? await defaultRemote(gitRoot) : null;
  const url = remote ? await remoteUrl(gitRoot, remote) : undefined;
  const repoIdentity = repoIdentityFromRemoteUrl(url ?? gitRoot);
  const sourceRepoName = (url ? repoNameFromRemoteUrl(url) : undefined) ?? basename(targetDir);
  const displayName = request.displayName?.trim() || basename(targetDir);
  const currentInfo = detectedRoot
    ? await readGitBranchInfo(gitRoot, request.mode === 'worktree' ? 'worktree' : 'in-place')
    : null;
  const chosenBranch = validatedBranch ?? currentInfo?.current ?? 'main';

  if (request.mode === 'worktree' && !detectedRoot) {
    return {
      ok: false,
      error: 'Isolated worktree mode requires a Git repository. Choose In-Place mode or initialize Git first.',
    };
  }

  let workspace: WorkspaceCreated;

  if (request.mode === 'worktree' && detectedRoot) {
    const workspaceName = generateWorkspaceName();
    const worktreePath = workspacePathFor(repoIdentity, workspaceName);
    const baseRef = remote && (await branchExists(gitRoot, `${remote}/${chosenBranch}`))
      ? `${remote}/${chosenBranch}`
      : chosenBranch;
    const newBranch = `studio/${workspaceName}`;
    const wt = await addWorktree({
      root: gitRoot,
      worktreePath,
      branch: newBranch,
      startPoint: baseRef,
    });
    if (!wt.ok) {
      return { ok: false, error: `Failed to create isolated worktree: ${'stderr' in wt ? String(wt.stderr) : 'check Git status'}` };
    }
    workspace = {
      workspacePath: worktreePath,
      workspaceName: displayName,
      branchName: newBranch,
      baseBranch: chosenBranch,
      sourceRepoName,
      sourcePath: targetDir,
      sourceRepoRoot: gitRoot,
      repoIdentity,
      copiedEnvFiles: [],
    };
  } else {
    // In-place mode: switch only when the caller explicitly requested a different branch.
    let activeBranch = currentInfo?.current ?? chosenBranch;
    if (detectedRoot && validatedBranch !== undefined && currentInfo && currentInfo.current !== validatedBranch) {
      const sw = await switchBranchInRepo({ workspacePath: targetDir, branch: validatedBranch });
      if (!sw.ok) {
        return { ok: false, error: `Failed to switch to branch ${validatedBranch}: ${sw.error}` };
      }
      activeBranch = sw.branch;
    }
    workspace = {
      workspacePath: targetDir,
      workspaceName: displayName,
      branchName: detectedRoot ? activeBranch : '',
      baseBranch: detectedRoot ? activeBranch : '',
      sourceRepoName,
      sourcePath: targetDir,
      sourceRepoRoot: gitRoot,
      repoIdentity,
      placement: 'in-place',
      ...(detectedRoot ? {} : { history: 'none' as const }),
      copiedEnvFiles: [],
    };
  }

  const existing = registeredProject(workspace.workspacePath);
  if (existing === undefined) {
    rememberProject(workspace, 'insert');
    nameUnnamedWorkspace(workspace.repoIdentity, sourceRepoName);
    broadcastWorkspacesChanged();
  }

  const commands = detectPackageCommands(workspace.workspacePath);
  const existingProfile = findWorkbenchProfile(workspace.workspacePath);
  const profile = saveWorkbenchProfile(
    existingProfile !== undefined
      ? {
          ...existingProfile,
          ...(request.designWritePolicy !== undefined ? { designWritePolicy: request.designWritePolicy } : {}),
          ...(request.designSpecPath?.trim() ? { designSpecPath: request.designSpecPath.trim() } : {}),
          ...(request.devCommand?.trim() ? { devCommand: request.devCommand.trim() } : {}),
          ...(request.verifyCommand?.trim() ? { verifyCommand: request.verifyCommand.trim() } : {}),
        }
      : defaultProfileFor(workspace.workspacePath, {
          stage: 'design',
          designWritePolicy: request.designWritePolicy ?? (detectedRoot ? 'sandbox' : 'free'),
          designSpecPath: request.designSpecPath?.trim() || detectDesignSpec(workspace.workspacePath) || '',
          devCommand: request.devCommand?.trim() || commands.devCommand,
          verifyCommand: request.verifyCommand?.trim() || commands.verifyCommand,
        }),
  );
  if (profile.devCommand.trim()) {
    syncDevCommandToProjectSetup(workspace.workspacePath, profile.devCommand, true);
  }

  return { ok: true, workspace: existing ?? workspace, profile };
}

export function validateGitBranchName(
  raw: string,
): { ok: true; branch: string } | { ok: false; error: string } {
  const branch = raw.trim();
  if (!branch) return { ok: false, error: 'Branch name cannot be empty.' };
  if (branch.startsWith('-') || branch.startsWith('/') || branch.endsWith('/') || branch.endsWith('.')) {
    return { ok: false, error: 'Invalid branch name.' };
  }
  if (
    branch.includes('..') ||
    branch.includes('@{') ||
    branch.includes('//') ||
    branch.endsWith('.lock') ||
    /[\s\x00-\x1f\x7f~^:?*[\\]/.test(branch)
  ) {
    return { ok: false, error: 'Branch name contains invalid Git characters.' };
  }
  return { ok: true, branch };
}

export async function switchBranchInRepo(request: BranchSwitchRequest): Promise<BranchSwitchResult> {
  const { workspacePath, branch, createIfMissing } = request;
  const validated = validateGitBranchName(branch);
  if (!validated.ok) return { ok: false, error: validated.error };
  const target = validated.branch;

  const root = await repoRoot(workspacePath);
  if (!root) return { ok: false, error: 'Current project folder is not a Git repository.' };

  const localCheck = await runGit(root, ['show-ref', '--verify', '--quiet', `refs/heads/${target}`]);
  if (localCheck.ok) {
    const sw = await runGit(root, ['checkout', target, '--']);
    if (!sw.ok) return { ok: false, error: sw.stderr };
    return { ok: true, branch: target };
  }

  const remoteCheck = await runGit(root, ['show-ref', '--verify', '--quiet', `refs/remotes/origin/${target}`]);
  if (remoteCheck.ok) {
    const sw = await runGit(root, ['checkout', '-b', target, `origin/${target}`]);
    if (!sw.ok) return { ok: false, error: sw.stderr };
    return { ok: true, branch: target };
  }

  if (createIfMissing) {
    const sw = await runGit(root, ['checkout', '-b', target]);
    if (!sw.ok) return { ok: false, error: sw.stderr };
    return { ok: true, branch: target };
  }

  return { ok: false, error: `Branch not found: ${target}` };
}

function safeRepoRelPath(root: string, candidate: string): string | null {
  const cleaned = candidate.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!cleaned || isAbsolute(cleaned) || cleaned.includes('\0')) return null;
  const resolvedRoot = resolve(root);
  const resolvedFile = resolve(resolvedRoot, cleaned);
  const rel = relative(resolvedRoot, resolvedFile);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return null;
  return rel.replace(/\\/g, '/');
}

function pruneEmptyParents(root: string, relPath: string, protectedDirs: ReadonlySet<string>): void {
  let parent = dirname(relPath).replace(/\\/g, '/');
  while (parent && parent !== '.' && !protectedDirs.has(parent)) {
    const absParent = join(root, parent);
    try {
      if (!existsSync(absParent)) break;
      if (readdirSync(absParent).length > 0) break;
      rmSync(absParent, { recursive: true, force: true });
    } catch {
      break;
    }
    parent = dirname(parent).replace(/\\/g, '/');
  }
}

export async function createTurnCheckpoint(
  workspacePath: string,
  label: string,
  options?: { turnId?: string; signal?: AbortSignal; runGitImpl?: typeof runGit },
): Promise<CheckpointCreateResult> {
  const signal = options?.signal;
  const git = options?.runGitImpl ?? runGit;
  if (signal?.aborted) {
    return { ok: false, error: 'Checkpoint timed out.' };
  }
  const root = await repoRoot(workspacePath);
  if (signal?.aborted) {
    return { ok: false, error: 'Checkpoint timed out.' };
  }
  if (!root) {
    return { ok: false, error: 'Git is not initialized in this project; cannot create a snapshot.' };
  }
  const head = await git(root, ['rev-parse', '--verify', 'HEAD'], 20_000, undefined, signal);
  if (signal?.aborted) return { ok: false, error: 'Checkpoint timed out.' };
  if (!head.ok || !head.stdout) {
    return { ok: false, error: 'No commits exist in this repository yet; cannot create a snapshot.' };
  }

  const status = await git(root, ['status', '--porcelain', '-uall', '--', '.', ':(exclude,glob)**/node_modules/**'], 20_000, undefined, signal);
  if (signal?.aborted) return { ok: false, error: 'Checkpoint timed out.' };
  if (!status.ok) {
    return { ok: false, error: `Failed to inspect working tree for checkpoint: ${status.stderr || 'git status failed'}` };
  }
  const dirtyFiles = status.stdout ? status.stdout.split('\n').filter(Boolean).length : 0;

  const checkpointId = randomUUID();
  let ref = '';
  if (dirtyFiles === 0) {
    // Fast path for verified clean working trees only: anchor directly to HEAD.
    ref = head.stdout;
    const anchor = await git(root, ['update-ref', `refs/onlook/checkpoints/${checkpointId}`, ref], 20_000, undefined, signal);
    if (signal?.aborted) return { ok: false, error: 'Checkpoint timed out.' };
    if (!anchor.ok) {
      return { ok: false, error: `Failed to anchor checkpoint ref: ${anchor.stderr}` };
    }
  } else {
    // Snapshot the full working tree (including untracked non-ignored files, excluding node_modules) via an isolated temporary GIT_INDEX_FILE.
    const tmpDir = mkdtempSync(join(tmpdir(), 'seaotter-cp-'));
    const tempIndex = join(tmpDir, 'index');
    try {
      const readTree = await git(root, ['read-tree', 'HEAD'], 20_000, { GIT_INDEX_FILE: tempIndex }, signal);
      if (signal?.aborted) return { ok: false, error: 'Checkpoint timed out.' };
      if (!readTree.ok) {
        return { ok: false, error: `Failed to initialize checkpoint index: ${readTree.stderr}` };
      }
      const stageAll = await git(
        root,
        ['add', '-A', '--', '.', ':(exclude,glob)**/node_modules/**'],
        30_000,
        { GIT_INDEX_FILE: tempIndex },
        signal,
      );
      if (signal?.aborted) return { ok: false, error: 'Checkpoint timed out.' };
      if (!stageAll.ok) {
        return { ok: false, error: `Failed to stage working tree for checkpoint: ${stageAll.stderr}` };
      }
      const writeTree = await git(root, ['write-tree'], 20_000, { GIT_INDEX_FILE: tempIndex }, signal);
      if (signal?.aborted) return { ok: false, error: 'Checkpoint timed out.' };
      if (!writeTree.ok || !writeTree.stdout) {
        return { ok: false, error: `Failed to write checkpoint tree: ${writeTree.stderr}` };
      }
      const commitTree = await git(
        root,
        [
          '-c',
          'user.name=SeaOtter',
          '-c',
          'user.email=studio@seaotter.local',
          'commit-tree',
          writeTree.stdout,
          '-p',
          head.stdout,
          '-m',
          `seaotter-checkpoint:${label.trim() || 'auto'}`,
        ],
        20_000,
        undefined,
        signal,
      );
      if (signal?.aborted) return { ok: false, error: 'Checkpoint timed out.' };
      if (!commitTree.ok || !commitTree.stdout) {
        return { ok: false, error: `Failed to create checkpoint commit: ${commitTree.stderr}` };
      }
      ref = commitTree.stdout;
      const anchor = await git(root, ['update-ref', `refs/onlook/checkpoints/${checkpointId}`, ref], 20_000, undefined, signal);
      if (signal?.aborted) return { ok: false, error: 'Checkpoint timed out.' };
      if (!anchor.ok) {
        return { ok: false, error: `Failed to anchor checkpoint ref: ${anchor.stderr}` };
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  const checkpoint: TurnCheckpoint = {
    id: checkpointId,
    workspacePath,
    ref,
    label: label.trim() || 'Auto pre-turn checkpoint',
    createdAt: new Date().toISOString(),
    dirtyFiles,
    ...(options?.turnId ? { turnId: options.turnId } : {}),
  };
  const previous = listCheckpoints(workspacePath);
  const kept = pushCheckpoint(checkpoint);
  const keptIds = new Set(kept.map((item) => item.id));
  for (const old of previous) {
    if (!keptIds.has(old.id)) {
      await runGit(root, ['update-ref', '-d', `refs/onlook/checkpoints/${old.id}`]);
    }
  }
  return { ok: true, checkpoint };
}

export function attachCheckpointTurnId(workspacePath: string, checkpointId: string, turnId: string): boolean {
  return updateCheckpointTurnId(workspacePath, checkpointId, turnId);
}

export async function revertTurnCheckpoint(
  request: CheckpointRevertRequest,
  options?: { runGitImpl?: typeof runGit },
): Promise<CheckpointRevertResult> {
  const git = options?.runGitImpl ?? runGit;
  const root = await repoRoot(request.workspacePath);
  if (!root) return { ok: false, error: 'Current folder is not a Git repository.' };

  const scopePrefix = relative(resolve(root), resolve(request.workspacePath)).replace(/\\/g, '/');
  if (scopePrefix.startsWith('..') || isAbsolute(scopePrefix)) {
    return { ok: false, error: 'Workspace path is outside the Git repository root.' };
  }
  const isScopedSubdir = scopePrefix !== '' && scopePrefix !== '.';
  const scopePathspec = isScopedSubdir ? scopePrefix : '.';
  const isWithinScope = (relPath: string): boolean =>
    !isScopedSubdir || relPath === scopePrefix || relPath.startsWith(`${scopePrefix}/`);

  const scopeProtectedDirs = new Set<string>();
  if (isScopedSubdir) {
    let dir = scopePrefix;
    while (dir && dir !== '.') {
      scopeProtectedDirs.add(dir);
      dir = dirname(dir).replace(/\\/g, '/');
    }
  }

  const checkpoint = findCheckpoint(request.workspacePath, request.checkpointId);
  if (!checkpoint) return { ok: false, error: 'Checkpoint not found.' };

  if (request.filePath) {
    const candidatePath =
      isScopedSubdir &&
      request.filePath !== scopePrefix &&
      !request.filePath.startsWith(`${scopePrefix}/`) &&
      !isAbsolute(request.filePath)
        ? `${scopePrefix}/${request.filePath}`
        : request.filePath;
    const rel = safeRepoRelPath(root, candidatePath);
    if (!rel) return { ok: false, error: `Invalid file path: ${request.filePath}` };
    if (!isWithinScope(rel)) {
      return { ok: false, error: `File path is outside the active project workspace: ${request.filePath}` };
    }
    const entryCheck = await git(root, ['ls-tree', '-z', checkpoint.ref, '--', rel]);
    if (!entryCheck.ok) {
      return {
        ok: false,
        error: `Failed to inspect checkpoint entry for ${rel}: ${entryCheck.stderr || 'git ls-tree failed'}`,
      };
    }
    if (entryCheck.rawStdout.trim() !== '') {
      const isTree = /^040000\s+tree\s/u.test(entryCheck.rawStdout);
      if (isTree) {
        const subTree = await git(root, ['ls-tree', '-r', '-z', '--name-only', checkpoint.ref, '--', rel]);
        if (!subTree.ok) {
          return { ok: false, error: `Failed to read checkpoint subtree for ${rel}: ${subTree.stderr}` };
        }
        const subSnapshot = new Set(subTree.rawStdout.split('\0').filter(Boolean));
        const subDirs = new Set<string>([rel, ...scopeProtectedDirs]);
        for (const sf of subSnapshot) {
          let p = dirname(sf).replace(/\\/g, '/');
          while (p && p !== '.' && p.startsWith(rel)) {
            subDirs.add(p);
            p = dirname(p).replace(/\\/g, '/');
          }
        }
        const curTracked = await git(root, ['ls-files', '-z', '--', rel]);
        const curUntracked = await git(root, ['ls-files', '--others', '--exclude-standard', '-z', '--', rel]);
        if (!curTracked.ok || !curUntracked.ok) {
          return {
            ok: false,
            error: `Failed to inspect working tree for ${rel}: ${curTracked.stderr || curUntracked.stderr}`,
          };
        }
        for (const candidate of [
          ...curTracked.rawStdout.split('\0').filter(Boolean),
          ...curUntracked.rawStdout.split('\0').filter(Boolean),
        ]) {
          const safeChild = safeRepoRelPath(root, candidate);
          if (safeChild && isWithinScope(safeChild) && !subSnapshot.has(safeChild) && !subDirs.has(safeChild)) {
            rmSync(join(root, safeChild), { recursive: true, force: true });
            pruneEmptyParents(root, safeChild, subDirs);
          }
        }
      } else {
        const absTarget = join(root, rel);
        try {
          if (existsSync(absTarget) && lstatSync(absTarget).isDirectory()) {
            rmSync(absTarget, { recursive: true, force: true });
          }
        } catch {
          // Proceed to git checkout.
        }
      }
      const res = await git(root, ['checkout', checkpoint.ref, '--', rel]);
      if (!res.ok) return { ok: false, error: `Failed to restore ${rel}: ${res.stderr}` };
      await git(root, ['reset', 'HEAD', '--', rel]);
      return { ok: true, restored: rel };
    }
    // Verified absent in checkpoint snapshot — safe to remove newly created path.
    rmSync(join(root, rel), { recursive: true, force: true });
    pruneEmptyParents(root, rel, scopeProtectedDirs);
    await git(root, ['rm', '--cached', '-r', '-f', '--ignore-unmatch', '--', rel]);
    return { ok: true, restored: `Removed newly added path ${rel}` };
  }

  const lsTree = await git(root, ['ls-tree', '-r', '-z', '--name-only', checkpoint.ref, '--', scopePathspec]);
  if (!lsTree.ok) {
    return { ok: false, error: `Failed to read checkpoint tree: ${lsTree.stderr}` };
  }
  const snapshotFiles = new Set(lsTree.rawStdout.split('\0').filter(Boolean));
  const snapshotDirs = new Set<string>(scopeProtectedDirs);
  for (const file of snapshotFiles) {
    let parent = dirname(file).replace(/\\/g, '/');
    while (parent && parent !== '.') {
      snapshotDirs.add(parent);
      parent = dirname(parent).replace(/\\/g, '/');
    }
  }

  // Remove any tracked or untracked non-ignored paths added within scope after the checkpoint.
  const currentTracked = await git(root, ['ls-files', '-z', '--', scopePathspec, ':(exclude,glob)**/node_modules/**']);
  const currentUntracked = await git(root, [
    'ls-files',
    '--others',
    '--exclude-standard',
    '-z',
    '--',
    scopePathspec,
    ':(exclude,glob)**/node_modules/**',
  ]);
  const currentEmptyDirs = await git(root, [
    'ls-files',
    '--others',
    '--exclude-standard',
    '--directory',
    '-z',
    '--',
    scopePathspec,
    ':(exclude,glob)**/node_modules/**',
  ]);
  if (!currentTracked.ok || !currentUntracked.ok || !currentEmptyDirs.ok) {
    return {
      ok: false,
      error: `Failed to inspect working tree before revert: ${currentTracked.stderr || currentUntracked.stderr || currentEmptyDirs.stderr}`,
    };
  }
  const currentAll = [
    ...currentTracked.rawStdout.split('\0').filter(Boolean),
    ...currentUntracked.rawStdout.split('\0').filter(Boolean),
    ...currentEmptyDirs.rawStdout.split('\0').filter(Boolean),
  ];
  for (const rawRel of currentAll) {
    const safeRel = safeRepoRelPath(root, rawRel);
    if (!safeRel || !isWithinScope(safeRel) || /(^|\/)node_modules(\/|$)/.test(safeRel)) continue;
    if (!snapshotFiles.has(safeRel) && !snapshotDirs.has(safeRel)) {
      rmSync(join(root, safeRel), { recursive: true, force: true });
      pruneEmptyParents(root, safeRel, snapshotDirs);
    }
  }

  // Clear any snapshot file path that was replaced on disk by a directory post-checkpoint.
  for (const file of snapshotFiles) {
    const safeFile = safeRepoRelPath(root, file);
    if (!safeFile || !isWithinScope(safeFile)) continue;
    const absPath = join(root, safeFile);
    try {
      if (existsSync(absPath) && lstatSync(absPath).isDirectory()) {
        rmSync(absPath, { recursive: true, force: true });
      }
    } catch {
      // Ignore stat race; checkout below reports if blocked.
    }
  }

  // Restore all files present in the scoped checkpoint tree, then reset real index back to HEAD.
  if (snapshotFiles.size > 0) {
    const checkoutRes = await git(root, ['checkout', checkpoint.ref, '--', scopePathspec]);
    if (!checkoutRes.ok) {
      return { ok: false, error: `Failed to restore checkpoint: ${checkoutRes.stderr}` };
    }
  }
  await git(root, ['reset', 'HEAD', '--', scopePathspec]);

  return { ok: true, restored: isScopedSubdir ? `Project directory (${scopePrefix})` : 'Full working tree (including untracked files)' };
}

function sanitizeActiveTaskId(rawTaskId: string | undefined): string {
  const cleaned = (rawTaskId ?? 'task-default')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'task-default';
}

function normalizeBlueprintPrefix(rawSegment: string): string | null {
  let cleaned = rawSegment
    .trim()
    .replace(/^['"`]+|['"`]+$/g, '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\/+|^\/+/, '');
  if (!cleaned || cleaned === '.' || cleaned === '..') return null;
  if (cleaned.endsWith('/**')) {
    cleaned = `${cleaned.slice(0, -3)}/`;
  } else if (cleaned.endsWith('/*')) {
    cleaned = `${cleaned.slice(0, -2)}/`;
  }
  return cleaned || null;
}

function readBlueprintReadOnlyPrefixes(workspacePath: string, gitRoot: string): string[] {
  const activeTaskId = sanitizeActiveTaskId(
    hasWorkbenchProfile(workspacePath) ? getWorkbenchProfile(workspacePath).activeTaskId : 'task-default',
  );
  const candidates = [
    join(workspacePath, '.onlook', 'specs', activeTaskId, 'spec.json'),
    join(gitRoot, '.onlook', 'specs', activeTaskId, 'spec.json'),
  ];
  const specFile = candidates.find((candidate) => existsSync(candidate));
  if (!specFile) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(specFile, 'utf8'));
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== 'object') return [];
  const rawBlocks = (parsed as { blocks?: unknown }).blocks;
  if (!Array.isArray(rawBlocks)) return [];

  const prefixes = new Set<string>();
  for (const rawBlock of rawBlocks) {
    if (!rawBlock || typeof rawBlock !== 'object') continue;
    const block = rawBlock as {
      id?: unknown;
      facet?: unknown;
      kind?: unknown;
      title?: unknown;
      struck?: unknown;
      columns?: unknown;
      rows?: unknown;
    };
    if (block.struck === true) continue;
    const blockId = typeof block.id === 'string' ? block.id : '';
    const blockKind = typeof block.kind === 'string' ? block.kind : '';
    const blockTitle = typeof block.title === 'string' ? block.title : '';
    const columns = Array.isArray(block.columns) ? block.columns.map((c) => String(c)) : [];
    const isTableLike = blockKind === 'table' || blockKind === 'module-table' || /module/i.test(blockId);
    if (!isTableLike || !Array.isArray(block.rows)) continue;

    const hasModuleCols =
      columns.some((c) => /module|path|file|dir/i.test(c)) &&
      columns.some((c) => /ownership|policy|access|write|permission|mode/i.test(c));
    const isModuleTable =
      /module/i.test(blockId) ||
      blockKind === 'module-table' ||
      block.facet === 'arch' ||
      /module|ownership|write\s*policy/i.test(blockTitle) ||
      hasModuleCols;
    if (!isModuleTable) continue;

    const pathColIdx = Math.max(0, columns.findIndex((c) => /module|path|file|dir/i.test(c)));
    const ownershipColIdx = columns.findIndex((c) => /ownership|policy|access|write|permission|mode/i.test(c));

    for (const rawRow of block.rows) {
      if (!rawRow || typeof rawRow !== 'object') continue;
      const row = rawRow as { cells?: unknown; struck?: unknown };
      if (row.struck === true || !Array.isArray(row.cells)) continue;
      const cells = row.cells.map((cell) => String(cell));
      const isReadOnly =
        ownershipColIdx >= 0
          ? /read[\s-]*only/i.test(cells[ownershipColIdx] ?? '')
          : cells.some((cell, idx) => idx !== pathColIdx && /read[\s-]*only/i.test(cell));
      if (!isReadOnly) continue;

      const rawPathCell = cells[pathColIdx] ?? '';
      for (const segment of rawPathCell.split(/[·,;|]+/)) {
        const prefix = normalizeBlueprintPrefix(segment);
        if (prefix) prefixes.add(prefix);
      }
    }
  }
  return [...prefixes];
}

function matchesBlueprintReadOnly(filePath: string, prefixes: readonly string[]): boolean {
  if (prefixes.length === 0) return false;
  const normalized = filePath.replace(/\\/g, '/').replace(/^\.\/+|^\/+/, '');
  for (const prefix of prefixes) {
    if (prefix.endsWith('/')) {
      if (normalized.startsWith(prefix)) return true;
    } else if (normalized === prefix || normalized.startsWith(`${prefix}/`)) {
      return true;
    }
  }
  return false;
}

export async function analyzeWorkspaceDiff(workspacePath: string): Promise<DiffGuardReport> {
  const inspectedAt = new Date().toISOString();
  const root = await repoRoot(workspacePath);
  if (!root) {
    return {
      workspacePath,
      branch: '',
      inspectedAt,
      files: [],
      hasRisk: false,
      summary: 'Non-Git workspace; diff guard skipped.',
    };
  }

  const readOnlyPrefixes = readBlueprintReadOnlyPrefixes(workspacePath, root);
  const [head, numstat, nameStatus] = await Promise.all([
    runGit(root, ['rev-parse', '--abbrev-ref', 'HEAD']),
    runGit(root, ['diff', '--numstat', '--no-renames', 'HEAD']),
    runGit(root, ['diff', '--name-status', '--no-renames', 'HEAD']),
  ]);
  const branch = head.ok ? head.stdout : 'main';
  const deletedPaths = new Set<string>();
  if (nameStatus.ok && nameStatus.stdout) {
    for (const nsLine of nameStatus.stdout.split('\n')) {
      const [statusCode, ...rest] = nsLine.split('\t');
      const relPath = rest.join('\t').trim();
      if (relPath && statusCode?.trim().startsWith('D')) {
        deletedPaths.add(relPath);
      }
    }
  }

  const lines = numstat.ok && numstat.stdout ? numstat.stdout.split('\n').filter(Boolean) : [];
  const files: DiffGuardFile[] = [];
  const seen = new Set<string>();

  for (const line of lines) {
    const [rawAdd, rawDel, ...pathParts] = line.split('\t');
    const filePath = pathParts.join('\t').trim();
    if (!filePath) continue;
    seen.add(filePath);
    const added = rawAdd === '-' ? 0 : Number.parseInt(rawAdd ?? '0', 10) || 0;
    const deleted = rawDel === '-' ? 0 : Number.parseInt(rawDel ?? '0', 10) || 0;

    let totalLines = 0;
    const showRes = await runGit(root, ['show', `HEAD:${filePath}`]);
    if (showRes.ok && showRes.stdout) {
      totalLines = showRes.stdout.split('\n').length;
    }

    const deletedRatio = totalLines > 0 ? deleted / totalLines : 0;
    const isSpec = isSpecArtifactPath(filePath);
    const isDefaultProtected = isProtectedPath(filePath);
    const isBlueprintReadOnly = !isSpec && matchesBlueprintReadOnly(filePath, readOnlyPrefixes);
    const isProtected = isDefaultProtected || isBlueprintReadOnly;
    const isFileDeleted = deletedPaths.has(filePath) || !existsSync(join(root, filePath));
    const isHeavyShrink =
      !isSpec &&
      ((deleted >= 60 && deleted > added * 1.5) ||
        (totalLines >= 40 && deletedRatio >= 0.35 && deleted > added * 1.4));

    let status: DiffGuardFile['status'] = 'ok';
    let reason: string | undefined;
    if (isSpec) {
      status = 'ok';
    } else if (isDefaultProtected && isHeavyShrink && !isFileDeleted) {
      status = 'blocked';
      reason = `Protected core file heavily reduced (-${deleted} lines, ${Math.round(deletedRatio * 100)}%); may overwrite existing logic`;
    } else if (isBlueprintReadOnly) {
      status = 'warning';
      reason = 'Modified Blueprint Read-Only module; review carefully';
    } else if (isDefaultProtected && (isFileDeleted || deleted >= 25)) {
      status = 'warning';
      reason = 'Protected entry/route/config has heavy deletions or was removed';
    } else if (!isDefaultProtected && (isHeavyShrink || deleted >= 80)) {
      status = 'warning';
      reason = `Large net deletion (-${deleted} / +${added} lines); verify existing frontend code was preserved`;
    } else if (isDefaultProtected) {
      status = 'ok';
      reason = 'Protected entry/config updated; review diff before shipping';
    }

    files.push({
      path: filePath,
      added,
      deleted,
      totalLines,
      deletedRatio,
      isProtected,
      status,
      ...(reason ? { reason } : {}),
    });
  }

  const untrackedRes = await runGit(root, ['status', '--porcelain', '-uall']);
  if (untrackedRes.ok && untrackedRes.stdout) {
    for (const rawLine of untrackedRes.stdout.split('\n')) {
      if (!rawLine.startsWith('?? ')) continue;
      let filePath = rawLine.slice(3).trim();
      if (filePath.startsWith('"') && filePath.endsWith('"')) {
        filePath = filePath.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
      }
      if (!filePath || seen.has(filePath)) continue;
      seen.add(filePath);
      let lineCount = 1;
      try {
        const absPath = join(root, filePath);
        const st = statSync(absPath);
        if (st.isFile() && st.size > 0 && st.size <= 512 * 1024) {
          const content = readFileSync(absPath, 'utf8');
          if (!content.includes('\0')) {
            lineCount = Math.max(1, content.split('\n').length);
          }
        }
      } catch {
        lineCount = 1;
      }
      const isBlueprintReadOnly = !isSpecArtifactPath(filePath) && matchesBlueprintReadOnly(filePath, readOnlyPrefixes);
      files.push({
        path: filePath,
        added: lineCount,
        deleted: 0,
        totalLines: lineCount,
        deletedRatio: 0,
        isProtected: isProtectedPath(filePath) || isBlueprintReadOnly,
        status: isBlueprintReadOnly ? 'warning' : 'ok',
        ...(isBlueprintReadOnly ? { reason: 'Modified Blueprint Read-Only module; review carefully' } : {}),
      });
    }
  }

  const riskCount = files.filter((file) => file.status === 'warning' || file.status === 'blocked').length;
  const summary = riskCount > 0
    ? `Flagged ${riskCount} file(s) with heavy deletions or protected entry edits. Review or undo.`
    : files.length > 0
      ? `${files.length} changed file(s); no destructive deletions detected.`
      : 'Working tree is clean.';

  return {
    workspacePath,
    branch,
    inspectedAt,
    files,
    hasRisk: riskCount > 0,
    summary,
  };
}

const MAX_DIFF_PREVIEW_LINES = 220;
const MAX_UNTRACKED_DIFF_BYTES = 256 * 1024;

function formatUntrackedFileAdditionDiff(absPath: string): string {
  try {
    if (!existsSync(absPath)) return '';
    const st = lstatSync(absPath);
    if (st.isSymbolicLink() || !st.isFile()) return '';
    if (st.size === 0 || st.size >= MAX_UNTRACKED_DIFF_BYTES) return '';
    const raw = readFileSync(absPath, 'utf8');
    if (raw.includes('\0')) return '';
    const lines = raw.replace(/\r?\n$/, '').split(/\r?\n/);
    return lines.map((line) => `+ ${line}`).join('\n');
  } catch {
    return '';
  }
}

export async function getWorkspaceFileDiff(request: WorkbenchFileDiffRequest): Promise<WorkbenchFileDiffResult> {
  const rawPath = typeof request.filePath === 'string' ? request.filePath.trim() : '';
  if (
    !rawPath ||
    rawPath.includes('\0') ||
    isAbsolute(rawPath) ||
    /^[A-Za-z]:[\\/]/.test(rawPath) ||
    !isStrictlyInside(request.workspacePath, resolve(request.workspacePath, rawPath))
  ) {
    return {
      ok: false,
      filePath: rawPath,
      diff: '',
      error: 'Invalid file path.',
    };
  }

  const absTarget = resolve(request.workspacePath, rawPath);
  const normalizedRel = relative(resolve(request.workspacePath), absTarget).replace(/\\/g, '/');
  const root = await repoRoot(request.workspacePath);

  let diffText = '';
  if (root && isStrictlyInside(root, absTarget)) {
    const gitRel = relative(resolve(root), absTarget).replace(/\\/g, '/');
    const hasHead = (await runGit(root, ['rev-parse', '--verify', 'HEAD'])).ok;
    if (hasHead) {
      const headDiff = await runGit(root, ['diff', '--no-color', '--no-ext-diff', 'HEAD', '--', gitRel]);
      diffText = headDiff.rawStdout.replace(/\r?\n$/, '');
    } else {
      const unstaged = await runGit(root, ['diff', '--no-color', '--no-ext-diff', '--', gitRel]);
      diffText = unstaged.rawStdout.replace(/\r?\n$/, '');
      if (!diffText) {
        const staged = await runGit(root, ['diff', '--no-color', '--no-ext-diff', '--cached', '--', gitRel]);
        diffText = staged.rawStdout.replace(/\r?\n$/, '');
      }
    }

    if (!diffText) {
      const isTracked = hasHead && (await runGit(root, ['ls-files', '--error-unmatch', '--', gitRel])).ok;
      if (!isTracked) {
        diffText = formatUntrackedFileAdditionDiff(absTarget);
      }
    }
  } else {
    diffText = formatUntrackedFileAdditionDiff(absTarget);
  }

  if (!diffText) {
    return {
      ok: true,
      filePath: normalizedRel,
      diff: '',
      truncated: false,
    };
  }

  const lines = diffText.split(/\r?\n/);
  const truncated = lines.length > MAX_DIFF_PREVIEW_LINES;
  const capped = truncated ? lines.slice(0, MAX_DIFF_PREVIEW_LINES).join('\n') : lines.join('\n');
  return {
    ok: true,
    filePath: normalizedRel,
    diff: capped,
    truncated,
  };
}

export async function runWorkspaceVerify(request: VerifyRunRequest): Promise<VerifyRunResult> {
  const profile = getWorkbenchProfile(request.workspacePath);
  const rawCommand = request.command?.trim() ?? profile.verifyCommand.trim();
  const hasManifest = existsSync(join(request.workspacePath, 'package.json')) || existsSync(join(request.workspacePath, 'tsconfig.json'));
  const isDefaultTsc = rawCommand === '' || rawCommand === 'pnpm tsc --noEmit' || rawCommand === 'npx tsc --noEmit';
  let command = rawCommand || 'npx tsc --noEmit';
  if (!hasManifest && isDefaultTsc) {
    if (existsSync(join(request.workspacePath, 'server.mjs'))) {
      command = 'node --check server.mjs';
    } else if (existsSync(join(request.workspacePath, 'index.mjs'))) {
      command = 'node --check index.mjs';
    } else if (existsSync(join(request.workspacePath, 'index.js'))) {
      command = 'node --check index.js';
    } else {
      return {
        ok: true,
        command: rawCommand || '(none)',
        exitCode: 0,
        durationMs: 0,
        output: 'No package.json or tsconfig.json detected; configure a custom verify command above to run checks.',
        ranAt: new Date().toISOString(),
      };
    }
  }
  const started = Date.now();
  try {
    const env = await resolveCommandEnv();
    const { stdout, stderr } = await execAsync(command, {
      cwd: request.workspacePath,
      env,
      timeout: 90_000,
      maxBuffer: 8 * 1024 * 1024,
    });
    return {
      ok: true,
      command,
      exitCode: 0,
      durationMs: Date.now() - started,
      output: [stdout, stderr].filter(Boolean).join('\n').trim() || 'Verification passed with no errors.',
      ranAt: new Date().toISOString(),
    };
  } catch (error) {
    const err = error as { code?: number; stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      command,
      exitCode: typeof err.code === 'number' ? err.code : 1,
      durationMs: Date.now() - started,
      output: [err.stdout, err.stderr, err.message].filter(Boolean).join('\n').trim(),
      ranAt: new Date().toISOString(),
    };
  }
}

export async function commitWorkspaceChanges(request: WorkbenchCommitRequest): Promise<WorkbenchCommitResult> {
  const root = await repoRoot(request.workspacePath);
  if (!root) return { ok: false, error: 'Current project is not a Git repository.' };

  const message = request.message.trim();
  if (!message) return { ok: false, error: 'Please enter a commit message.' };

  if (Array.isArray(request.files)) {
    const safeFiles = request.files
      .map((f) => safeRepoRelPath(root, f))
      .filter((f): f is string => f !== null);
    if (safeFiles.length === 0) {
      return { ok: false, error: 'Select at least one changed file to commit.' };
    }
    await runGit(root, ['reset', 'HEAD']);
    const addRes = await runGit(root, ['add', '-A', '--', ...safeFiles]);
    if (!addRes.ok) return { ok: false, error: `Failed to stage selected files: ${addRes.stderr}` };
  } else {
    const addRes = await runGit(root, ['add', '-A']);
    if (!addRes.ok) return { ok: false, error: `Failed to stage changes: ${addRes.stderr}` };
  }

  const commitRes = await runGit(root, ['commit', '-m', message]);
  if (!commitRes.ok) {
    return { ok: false, error: commitRes.stderr || 'Nothing to commit or commit failed.' };
  }

  const shaRes = await runGit(root, ['rev-parse', '--short', 'HEAD']);
  const branchRes = await runGit(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const branch = branchRes.ok ? branchRes.stdout : 'main';

  if (request.push) {
    const pushRes = await runGit(root, ['push', '-u', 'origin', branch], 45_000);
    if (!pushRes.ok) {
      return {
        ok: false,
        commitSha: shaRes.stdout,
        branch,
        error: `Committed locally (${shaRes.stdout}), but push failed: ${pushRes.stderr}`,
      };
    }
  }

  return {
    ok: true,
    commitSha: shaRes.stdout,
    branch,
    message: request.push ? `Committed and pushed to origin/${branch} (${shaRes.stdout})` : `Committed to ${branch} (${shaRes.stdout})`,
  };
}

export function validateGithubRepoName(raw: string): { ok: true; name: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'Repository name cannot be empty.' };
  }
  if (trimmed.includes('..') || trimmed.includes('/') || trimmed.includes('\\')) {
    return { ok: false, error: 'Repository name cannot contain path separators or "..".' };
  }
  if (/\.git$/i.test(trimmed)) {
    return { ok: false, error: 'Omit the .git suffix from the repository name.' };
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(trimmed)) {
    return {
      ok: false,
      error: 'Repository name must start with a letter or digit and contain only letters, digits, ".", "_", or "-".',
    };
  }
  return { ok: true, name: trimmed };
}

export function starterIndexHtml(repoName: string, description: string): string {
  const safeName = repoName.replace(/[<>&"]/g, '');
  const safeDesc = (description || 'Interactive starter workspace initialized with SeaOtter.').replace(/[<>&"]/g, '');
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${safeName}</title>
    <style>
      :root { color-scheme: light; font-family: Inter, -apple-system, BlinkMacSystemFont, sans-serif; }
      body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f8f9fa; color: #18181b; }
      main { max-width: 520px; width: calc(100% - 32px); background: #fff; border: 1px solid #e4e4e7; border-radius: 12px; padding: 28px; box-sizing: border-box; }
      .tag { display: inline-flex; align-items: center; gap: 6px; font-size: 11px; font-weight: 600; color: #2563eb; margin-bottom: 12px; }
      .dot { width: 7px; height: 7px; border-radius: 999px; background: #2563eb; }
      h1 { margin: 0 0 8px; font-size: 20px; font-weight: 650; letter-spacing: -0.02em; }
      p { margin: 0; font-size: 13px; line-height: 1.55; color: #52525b; }
    </style>
  </head>
  <body>
    <main>
      <div class="tag"><span class="dot"></span>SeaOtter Ready</div>
      <h1>${safeName}</h1>
      <p>${safeDesc}</p>
    </main>
  </body>
</html>
`;
}

const STARTER_SERVER_MJS = `import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, normalize, resolve, sep } from 'node:path';

const PORT = Number(process.env.PORT || 5173);
const ROOT = resolve(process.cwd());
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

const server = createServer(async (req, res) => {
  const rawPath = (req.url || '/').split('?')[0] || '/';
  let urlPath = '/';
  try {
    urlPath = decodeURIComponent(rawPath);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad request');
    return;
  }
  const rel = urlPath === '/' ? 'index.html' : normalize(urlPath).replace(/^(\\.\\.(\\/|\\\\|$))+/, '').replace(/^\\/+/, '');
  const fullPath = resolve(ROOT, rel);
  if (fullPath !== ROOT && !fullPath.startsWith(ROOT + sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }
  try {
    const content = await readFile(fullPath);
    res.writeHead(200, { 'Content-Type': MIME[extname(fullPath)] || 'application/octet-stream' });
    res.end(content);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
});

server.listen(PORT, '127.0.0.1', () => {
  process.stdout.write(\`Preview server listening at http://127.0.0.1:\${PORT}\\n\`);
});
`;

async function runGh(args: string[], cwd: string, timeoutMs = 60_000): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  try {
    const env = await resolveCommandEnv();
    const { stdout, stderr } = await execFileAsync('gh', args, {
      cwd,
      env,
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
    });
    return { ok: true, stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      stdout: (err.stdout ?? '').trim(),
      stderr: (err.stderr ?? err.message ?? 'GitHub CLI command failed').trim(),
    };
  }
}

export async function createGithubRepository(
  request: CreateGithubRepoRequest,
  options?: { revealWorkspace?: (workspacePath: string) => void },
): Promise<CreateGithubRepoResult> {
  const validated = validateGithubRepoName(request.name);
  if (!validated.ok) return { ok: false, error: validated.error };
  const repoName = validated.name;
  const visibility = request.visibility === 'public' ? 'public' : 'private';
  const description = request.description?.trim() ?? '';
  const scaffold = request.scaffold === 'empty' ? 'empty' : 'web-starter';

  const parentDir = request.parentDir?.trim()
    ? resolve(expandTilde(request.parentDir.trim()))
    : join(homedir(), 'Projects');
  const localPath = resolve(parentDir, repoName);
  if (!isStrictlyInside(parentDir, localPath)) {
    return { ok: false, error: `Invalid repository target path: ${repoName}` };
  }

  if (!request.localOnly) {
    const authCheck = await runGh(['auth', 'status'], homedir(), 15_000);
    if (!authCheck.ok) {
      return {
        ok: false,
        error: 'GitHub CLI (gh) is not authenticated. Run "gh auth login" in a terminal and try again.',
      };
    }
  }

  if (existsSync(localPath)) {
    try {
      if (readdirSync(localPath).length > 0) {
        return { ok: false, error: `Target directory already exists and is not empty: ${localPath}` };
      }
    } catch {
      return { ok: false, error: `Unable to inspect existing path: ${localPath}` };
    }
  }

  mkdirSync(localPath, { recursive: true });
  writeFileSync(
    join(localPath, 'README.md'),
    `# ${repoName}\n\n${description || 'Created with SeaOtter.'}\n`,
    'utf8',
  );
  writeFileSync(join(localPath, '.gitignore'), 'node_modules/\ndist/\n.DS_Store\n*.log\n', 'utf8');

  if (scaffold === 'web-starter') {
    const pkg = {
      name: repoName.toLowerCase(),
      private: true,
      version: '0.1.0',
      type: 'module',
      scripts: {
        dev: 'node server.mjs',
        typecheck: 'node --check server.mjs',
      },
    };
    writeFileSync(join(localPath, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
    writeFileSync(join(localPath, 'server.mjs'), STARTER_SERVER_MJS, 'utf8');
    writeFileSync(join(localPath, 'index.html'), starterIndexHtml(repoName, description), 'utf8');
  }

  const initRes = await runGit(localPath, ['init', '-b', 'main']);
  if (!initRes.ok) {
    return { ok: false, error: `Failed to initialize git repository: ${initRes.stderr}` };
  }

  const addRes = await runGit(localPath, ['add', '-A']);
  if (!addRes.ok) {
    return { ok: false, error: `Failed to stage starter files: ${addRes.stderr}` };
  }

  let commitRes = await runGit(localPath, ['commit', '-m', `chore: initialize ${repoName}`]);
  if (!commitRes.ok) {
    commitRes = await runGit(localPath, [
      '-c',
      'user.name=SeaOtter',
      '-c',
      'user.email=studio@seaotter.local',
      'commit',
      '-m',
      `chore: initialize ${repoName}`,
    ]);
  }
  if (!commitRes.ok) {
    return { ok: false, error: `Failed to create initial commit: ${commitRes.stderr}` };
  }

  let repoUrl = localPath;
  if (!request.localOnly) {
    const ghArgs = [
      'repo',
      'create',
      repoName,
      visibility === 'private' ? '--private' : '--public',
      '--source',
      localPath,
      '--remote',
      'origin',
      '--push',
    ];
    if (description) {
      ghArgs.push('--description', description);
    }

    const created = await runGh(ghArgs, localPath, 60_000);
    if (!created.ok) {
      return {
        ok: false,
        error: `GitHub repository creation failed: ${created.stderr || created.stdout || 'check gh permissions and repository availability'}`,
      };
    }

    const remoteRes = await runGit(localPath, ['remote', 'get-url', 'origin']);
    const stdoutUrl = created.stdout.match(/https:\/\/github\.com\/[^\s]+/i)?.[0];
    repoUrl = (remoteRes.ok && remoteRes.stdout) ? remoteRes.stdout.replace(/\.git$/i, '') : (stdoutUrl ?? `https://github.com/${repoName}`);
  }

  const imported = await importCustomRepository({
    source: 'local',
    pathOrUrl: localPath,
    branch: 'main',
    mode: 'in-place',
    displayName: repoName,
    designWritePolicy: 'free',
    ...(scaffold === 'web-starter' ? { devCommand: 'node server.mjs', verifyCommand: 'npm run typecheck' } : {}),
  });
  if (!imported.ok) {
    return { ok: false, error: `Project created at ${repoUrl}, but failed to import into SeaOtter: ${imported.error}` };
  }

  if (request.openInStudio !== false) {
    options?.revealWorkspace?.(imported.workspace.workspacePath);
  }

  return {
    ok: true,
    repoName,
    repoUrl,
    localPath,
    branch: 'main',
    workspace: imported.workspace,
    profile: imported.profile,
  };
}
