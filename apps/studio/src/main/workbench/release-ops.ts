import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
import type {
  DeployLogRequest,
  DeployStreamEvent,
  GhCliStatusResult,
  ReleaseCommitItem,
  ReleaseOverviewResult,
  ReleaseTagRequest,
  ReleaseTagResult,
  ReleaseWorkflowRun,
  WorkbenchCreatePrRequest,
  WorkbenchCreatePrResult,
} from '@studio/events';
import { hostExecutable } from '../env/executable.js';
import { runtimeEnvSync, type Env } from '../env/shell-env.js';
import { terminateWindowsTree, windowsLaunch } from '../env/windows.js';
import { withCurrentWindowsPath } from '../env/windows-path.js';
import { canonicalPath } from '../lib/canonical-path.js';
import { repoRoot } from '../workspace/git.js';

const execFileAsync = promisify(execFile);

const GIT_SAFE_ARGS = [
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'protocol.ext.allow=never',
] as const;

const REPO_SLUG_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

type DeployStreamListener = (event: DeployStreamEvent) => void;

const runningDeployStreams = new Map<string, ChildProcess>();
const runningDeployControllers = new Map<string, AbortController>();
let deployListener: DeployStreamListener = () => {};

export function setDeployStreamListener(listener: DeployStreamListener): void {
  deployListener = listener;
}

function emitDeploy(event: DeployStreamEvent): void {
  deployListener(event);
}

export function isValidRepoSlug(slug: string | undefined): slug is string {
  if (!slug || !REPO_SLUG_PATTERN.test(slug)) return false;
  const [owner, repo] = slug.split('/');
  return owner !== '.' && owner !== '..' && repo !== '.' && repo !== '..';
}

export function parseGithubRepoSlug(remoteUrl: string): string | undefined {
  const trimmed = remoteUrl.trim();
  if (!trimmed) return undefined;
  const httpsMatch = /^https?:\/\/(?:www\.)?github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(trimmed);
  if (httpsMatch && httpsMatch[1] && httpsMatch[2]) {
    const slug = `${httpsMatch[1]}/${httpsMatch[2]}`;
    return isValidRepoSlug(slug) ? slug : undefined;
  }
  const sshMatch = /^git@github\.com:([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(trimmed);
  if (sshMatch && sshMatch[1] && sshMatch[2]) {
    const slug = `${sshMatch[1]}/${sshMatch[2]}`;
    return isValidRepoSlug(slug) ? slug : undefined;
  }
  const sshProtoMatch = /^ssh:\/\/git@github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(trimmed);
  if (sshProtoMatch && sshProtoMatch[1] && sshProtoMatch[2]) {
    const slug = `${sshProtoMatch[1]}/${sshProtoMatch[2]}`;
    return isValidRepoSlug(slug) ? slug : undefined;
  }
  return undefined;
}

export function validateTagName(raw: string): { ok: true; tag: string } | { ok: false; error: string } {
  const tag = raw.trim();
  if (!tag) return { ok: false, error: 'Tag name cannot be empty.' };
  if (tag.includes('..') || tag.includes('/') || tag.includes('\\')) {
    return { ok: false, error: 'Tag name cannot contain "..", "/", or "\\".' };
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(tag)) {
    return {
      ok: false,
      error: 'Tag name must start with a letter or digit and use only letters, digits, ".", "_", or "-".',
    };
  }
  return { ok: true, tag };
}

export function parseGhRunsJson(raw: string): ReleaseWorkflowRun[] {
  if (!raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const runs: ReleaseWorkflowRun[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const id = typeof rec.databaseId === 'number' ? rec.databaseId : Number(rec.id);
      if (!Number.isFinite(id) || id <= 0) continue;
      runs.push({
        id,
        name: typeof rec.name === 'string' && rec.name ? rec.name : 'Workflow',
        displayTitle: typeof rec.displayTitle === 'string' ? rec.displayTitle : '',
        status: typeof rec.status === 'string' ? rec.status : 'unknown',
        conclusion: typeof rec.conclusion === 'string' ? rec.conclusion : '',
        branch: typeof rec.headBranch === 'string' ? rec.headBranch : '',
        event: typeof rec.event === 'string' ? rec.event : '',
        url: typeof rec.url === 'string' ? rec.url : '',
        createdAt: typeof rec.createdAt === 'string' ? rec.createdAt : '',
        updatedAt: typeof rec.updatedAt === 'string' ? rec.updatedAt : '',
      });
    }
    return runs;
  } catch {
    return [];
  }
}

export function parseGitLogLines(raw: string): ReleaseCommitItem[] {
  if (!raw.trim()) return [];
  const items: ReleaseCommitItem[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [sha, subject, relativeDate, author, refs] = line.split('\x1f');
    if (!sha) continue;
    items.push({
      sha: sha.trim(),
      subject: (subject ?? '').trim(),
      relativeDate: (relativeDate ?? '').trim(),
      author: (author ?? '').trim(),
      ...(refs?.trim() ? { refs: refs.trim() } : {}),
    });
  }
  return items;
}

async function resolveReleaseEnv(): Promise<Env> {
  const base = runtimeEnvSync();
  const resolved = process.platform === 'win32' ? await withCurrentWindowsPath(base) : base;
  return {
    ...resolved,
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
  };
}

async function execGit(
  args: string[],
  cwd: string,
  timeoutMs = 20_000,
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return execBin('git', [...GIT_SAFE_ARGS, ...args], cwd, timeoutMs);
}

async function execBin(
  bin: string,
  args: string[],
  cwd: string,
  timeoutMs = 20_000,
  signal?: AbortSignal,
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  try {
    const env = await resolveReleaseEnv();
    const resolvedBin = process.platform === 'win32' ? (hostExecutable(bin, cwd, env) ?? bin) : bin;
    const launch = process.platform === 'win32'
      ? windowsLaunch(resolvedBin, args, env)
      : { bin: resolvedBin, args, windowsVerbatimArguments: undefined };
    const { stdout, stderr } = await execFileAsync(launch.bin, launch.args, {
      cwd,
      env,
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
      ...(launch.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      ...(signal ? { signal } : {}),
    });
    return { ok: true, stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      stdout: (err.stdout ?? '').trim(),
      stderr: (err.stderr ?? err.message ?? `${bin} failed`).trim(),
    };
  }
}

export async function inspectWorkspaceRelease(workspacePath: string): Promise<ReleaseOverviewResult> {
  const inspectedAt = new Date().toISOString();
  const root = await repoRoot(workspacePath);
  if (!root) {
    return {
      workspacePath,
      branch: '',
      ahead: 0,
      behind: 0,
      ghAuthed: false,
      workflows: [],
      recentCommits: [],
      tags: [],
      inspectedAt,
      warning: 'Current folder is not a Git repository.',
    };
  }

  const [branchRes, remoteRes, aheadRes, logRes, tagRes] = await Promise.all([
    execGit(['rev-parse', '--abbrev-ref', 'HEAD'], root),
    execGit(['remote', 'get-url', 'origin'], root),
    execGit(['rev-list', '--left-right', '--count', '@{u}...HEAD'], root),
    execGit(['log', '-n', '8', '--pretty=format:%h%x1f%s%x1f%cr%x1f%an%x1f%D'], root),
    execGit(['tag', '--sort=-creatordate'], root),
  ]);

  const branch = branchRes.ok && branchRes.stdout && branchRes.stdout !== 'HEAD' ? branchRes.stdout : 'main';
  const remoteUrl = remoteRes.ok && remoteRes.stdout ? remoteRes.stdout : undefined;
  const repoSlug = remoteUrl ? parseGithubRepoSlug(remoteUrl) : undefined;

  let ahead = 0;
  let behind = 0;
  if (aheadRes.ok && aheadRes.stdout) {
    const [rawBehind, rawAhead] = aheadRes.stdout.split(/\s+/);
    behind = Number.parseInt(rawBehind ?? '0', 10) || 0;
    ahead = Number.parseInt(rawAhead ?? '0', 10) || 0;
  }

  const recentCommits = logRes.ok ? parseGitLogLines(logRes.stdout) : [];
  const tags = tagRes.ok && tagRes.stdout ? tagRes.stdout.split(/\r?\n/).filter(Boolean).slice(0, 12) : [];

  if (!repoSlug) {
    return {
      workspacePath,
      ...(remoteUrl ? { remoteUrl } : {}),
      branch,
      ahead,
      behind,
      ghAuthed: false,
      workflows: [],
      recentCommits,
      tags,
      inspectedAt,
    };
  }

  const [authSettled, runsSettled, pagesSettled] = await Promise.allSettled([
    execBin('gh', ['auth', 'status'], root, 15_000),
    execBin(
      'gh',
      [
        'run',
        'list',
        '-R',
        repoSlug,
        '-L',
        '8',
        '--json',
        'databaseId,name,displayTitle,status,conclusion,headBranch,event,url,createdAt,updatedAt',
      ],
      root,
      20_000,
    ),
    execBin('gh', ['api', `repos/${repoSlug}/pages`, '--jq', '.html_url'], root, 15_000),
  ]);

  const ghAuthed = authSettled.status === 'fulfilled' && authSettled.value.ok;
  const workflows =
    runsSettled.status === 'fulfilled' && runsSettled.value.ok
      ? parseGhRunsJson(runsSettled.value.stdout)
      : [];
  const pagesUrl =
    pagesSettled.status === 'fulfilled' && pagesSettled.value.ok && /^https?:\/\//i.test(pagesSettled.value.stdout)
      ? pagesSettled.value.stdout
      : undefined;

  let warning: string | undefined;
  if (!ghAuthed) {
    warning = 'GitHub CLI (gh) is not authenticated; run "gh auth login" to inspect CI workflows and live logs.';
  } else if (runsSettled.status === 'fulfilled' && !runsSettled.value.ok && runsSettled.value.stderr) {
    warning = runsSettled.value.stderr;
  }

  return {
    workspacePath,
    repoSlug,
    ...(remoteUrl ? { remoteUrl } : {}),
    branch,
    ahead,
    behind,
    ghAuthed,
    ...(pagesUrl ? { pagesUrl } : {}),
    workflows,
    recentCommits,
    tags,
    inspectedAt,
    ...(warning ? { warning } : {}),
  };
}

export async function createReleaseTag(request: ReleaseTagRequest): Promise<ReleaseTagResult> {
  const validated = validateTagName(request.tag);
  if (!validated.ok) return { ok: false, error: validated.error };
  const root = await repoRoot(request.workspacePath);
  if (!root) return { ok: false, error: 'Current project is not a Git repository.' };

  const message = request.message?.trim();
  const tagArgs = message
    ? ['tag', '-a', validated.tag, '-m', message]
    : ['tag', validated.tag];
  const created = await execGit(tagArgs, root);
  if (!created.ok) {
    return { ok: false, error: created.stderr || 'Failed to create tag.' };
  }

  if (request.push) {
    const pushed = await execGit(['push', 'origin', `refs/tags/${validated.tag}`], root, 45_000);
    if (!pushed.ok) {
      return {
        ok: false,
        error: `Tag "${validated.tag}" created locally, but push failed: ${pushed.stderr}`,
      };
    }
    return { ok: true, tag: validated.tag, pushed: true };
  }
  return { ok: true, tag: validated.tag, pushed: false };
}

export function getGhInstallCommand(platform: NodeJS.Platform = process.platform): string {
  if (platform === 'darwin') return 'brew install gh';
  if (platform === 'win32') return 'winget install --id GitHub.cli';
  return 'sudo apt install gh';
}

export function parseGhAuthAccount(output: string): string | undefined {
  const match = /Logged in to [^\s]+ (?:account|as) ([A-Za-z0-9_.-]+)/i.exec(output);
  return match?.[1] || undefined;
}

export async function checkGhCliStatus(): Promise<GhCliStatusResult> {
  const installCommand = getGhInstallCommand();
  const loginCommand = 'gh auth login';
  const cwd = homedir();

  const versionRes = await execBin('gh', ['--version'], cwd, 10_000);
  if (!versionRes.ok) {
    return {
      installed: false,
      authenticated: false,
      installCommand,
      loginCommand,
      detail: 'GitHub CLI (gh) is not installed.',
    };
  }

  const authRes = await execBin('gh', ['auth', 'status'], cwd, 15_000);
  const combined = [authRes.stdout, authRes.stderr].filter(Boolean).join('\n').trim();
  const account = parseGhAuthAccount(combined);

  if (!authRes.ok) {
    const firstLine = combined.split(/\r?\n/).find((line) => line.trim().length > 0)?.trim();
    return {
      installed: true,
      authenticated: false,
      ...(account ? { account } : {}),
      installCommand,
      loginCommand,
      detail: firstLine || 'GitHub CLI (gh) is not authenticated.',
    };
  }

  const versionLine = versionRes.stdout.split(/\r?\n/)[0]?.trim();
  return {
    installed: true,
    authenticated: true,
    ...(account ? { account } : {}),
    installCommand,
    loginCommand,
    ...(versionLine ? { detail: versionLine } : {}),
  };
}

function isValidPrBranchArg(raw: string): boolean {
  if (!raw || raw.startsWith('-') || raw.startsWith('/') || raw.endsWith('/') || raw.endsWith('.')) {
    return false;
  }
  return !(
    raw.includes('..') ||
    raw.includes('@{') ||
    raw.includes('//') ||
    raw.endsWith('.lock') ||
    /[\s\x00-\x1f\x7f~^:?*[\\]/.test(raw)
  );
}

export async function createWorkspacePullRequest(
  request: WorkbenchCreatePrRequest,
): Promise<WorkbenchCreatePrResult> {
  const title = request.title.trim();
  if (!title) {
    return { ok: false, error: 'Pull Request title cannot be empty.' };
  }

  const rawBase = request.baseBranch?.trim();
  if (rawBase && !isValidPrBranchArg(rawBase)) {
    return { ok: false, error: 'Invalid base branch name.' };
  }

  const root = await repoRoot(request.workspacePath);
  if (!root) {
    return { ok: false, error: 'Current project is not a Git repository.' };
  }

  const branchRes = await execGit(['rev-parse', '--abbrev-ref', 'HEAD'], root);
  const branch = branchRes.ok ? branchRes.stdout.trim() : '';
  const targetBase = rawBase ?? (branch === 'master' ? 'master' : 'main');
  if (!branch || branch === 'HEAD') {
    return {
      ok: false,
      error: 'Switch to a feature branch before creating a Pull Request (currently on HEAD).',
    };
  }
  if ((branch === 'main' || branch === 'master' || branch === targetBase) && branch === targetBase) {
    return {
      ok: false,
      error: `Switch to a feature branch before creating a Pull Request (currently on ${branch}).`,
    };
  }

  const ghStatus = await checkGhCliStatus();
  if (!ghStatus.installed) {
    return {
      ok: false,
      error: `GitHub CLI (gh) is not installed. Run "${ghStatus.installCommand}" first.`,
    };
  }
  if (!ghStatus.authenticated) {
    return {
      ok: false,
      error: `GitHub CLI (gh) is not authenticated. Run "${ghStatus.loginCommand}" first.`,
    };
  }

  const pushRes = await execGit(['push', '-u', 'origin', 'HEAD'], root, 60_000);
  if (!pushRes.ok) {
    return {
      ok: false,
      error: `Failed to push branch "${branch}" to origin: ${pushRes.stderr || pushRes.stdout || 'check remote permissions'}`,
    };
  }

  const prArgs = ['pr', 'create', '--title', title, '--body', request.body ?? ''];
  if (rawBase) {
    prArgs.push('--base', rawBase);
  }
  const prRes = await execBin('gh', prArgs, root, 60_000);
  if (!prRes.ok) {
    return {
      ok: false,
      error: prRes.stderr || prRes.stdout || 'Failed to create Pull Request.',
    };
  }

  const combined = [prRes.stdout, prRes.stderr].filter(Boolean).join('\n');
  const stdoutUrl =
    combined.match(/https:\/\/github\.com\/[^\s]+/i)?.[0] ??
    prRes.stdout.split(/\r?\n/).find((line) => /^https?:\/\//i.test(line.trim()))?.trim() ??
    prRes.stdout;

  return {
    ok: true,
    url: stdoutUrl,
    branch,
  };
}

function isProcessGroupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function killChildTree(child: ChildProcess): void {
  const pid = child.pid;
  if (!pid || pid <= 1) {
    try {
      child.kill('SIGTERM');
    } catch {
      // Already exited.
    }
    return;
  }
  if (process.platform === 'win32') {
    void terminateWindowsTree(pid).catch(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Already exited.
      }
    });
    return;
  }

  let killedGroup = false;
  try {
    process.kill(-pid, 'SIGTERM');
    killedGroup = true;
  } catch {
    try {
      child.kill('SIGTERM');
    } catch {
      return;
    }
  }

  const escalation = setTimeout(() => {
    if (killedGroup && isProcessGroupAlive(pid)) {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        // Already exited.
      }
    } else if (child.exitCode === null && child.signalCode === null && isPidAlive(pid)) {
      try {
        child.kill('SIGKILL');
      } catch {
        // Already exited.
      }
    }
  }, 2_000);
  escalation.unref();
}

export function stopDeployLogStream(workspacePath: string): boolean {
  const key = canonicalPath(workspacePath);
  let stopped = false;
  const controller = runningDeployControllers.get(key);
  if (controller) {
    runningDeployControllers.delete(key);
    controller.abort();
    stopped = true;
  }
  const child = runningDeployStreams.get(key);
  if (child) {
    runningDeployStreams.delete(key);
    killChildTree(child);
    stopped = true;
  }
  return stopped;
}

export function stopAllDeployLogs(): void {
  for (const [key, controller] of runningDeployControllers.entries()) {
    runningDeployControllers.delete(key);
    controller.abort();
  }
  for (const [key, child] of runningDeployStreams.entries()) {
    runningDeployStreams.delete(key);
    killChildTree(child);
  }
}

async function streamGhRunLogsViaApi(
  workspacePath: string,
  repoSlug: string,
  runId: number,
  failedOnly: boolean,
  streamId: string,
  controller: AbortController,
): Promise<void> {
  const key = canonicalPath(workspacePath);
  const { signal } = controller;
  const started = Date.now();
  const label = failedOnly ? `Failed logs · run ${runId}` : `Deployment logs · run ${runId}`;
  emitDeploy({
    streamId,
    workspacePath,
    kind: 'start',
    source: 'gh-run-log',
    label,
    runId,
    ts: new Date().toISOString(),
  });

  const emitText = (chunk: string, stream: 'stdout' | 'stderr' = 'stdout') => {
    if (signal.aborted) return;
    emitDeploy({
      streamId,
      workspacePath,
      kind: 'chunk',
      source: 'gh-run-log',
      stream,
      chunk,
      runId,
      ts: new Date().toISOString(),
    });
  };

  try {
    const jobsRes = await execBin(
      'gh',
      ['api', `repos/${repoSlug}/actions/runs/${runId}/jobs`],
      workspacePath,
      20_000,
      signal,
    );
    if (signal.aborted) {
      emitDeploy({
        streamId,
        workspacePath,
        kind: 'done',
        source: 'gh-run-log',
        label,
        runId,
        ok: false,
        exitCode: 130,
        durationMs: Date.now() - started,
        ts: new Date().toISOString(),
      });
      return;
    }
    if (!jobsRes.ok) {
      emitText(`Failed to fetch workflow jobs: ${jobsRes.stderr || 'unknown error'}\n`, 'stderr');
      emitDeploy({
        streamId,
        workspacePath,
        kind: 'done',
        source: 'gh-run-log',
        label,
        runId,
        ok: false,
        exitCode: 1,
        durationMs: Date.now() - started,
        ts: new Date().toISOString(),
      });
      return;
    }

    const parsed = JSON.parse(jobsRes.stdout) as {
      jobs?: {
        id: number;
        name: string;
        status: string;
        conclusion: string | null;
        steps?: { name: string; status: string; conclusion: string | null }[];
      }[];
    };
    const jobs = parsed.jobs ?? [];
    const targetJobs = failedOnly
      ? jobs.filter((j) => j.conclusion === 'failure' || j.conclusion === 'timed_out')
      : jobs;

    if (targetJobs.length === 0) {
      emitText(failedOnly ? 'No failed jobs found for this workflow run.\n' : 'No jobs found for this workflow run.\n');
    }

    let ok = true;
    for (const job of targetJobs) {
      if (signal.aborted) break;
      emitText(`\n=== Job: ${job.name} (${job.conclusion || job.status}) · ID ${job.id} ===\n`);
      for (const step of job.steps ?? []) {
        const mark = step.conclusion === 'success' ? '✓' : step.conclusion === 'failure' ? '✗' : '•';
        emitText(`  ${mark} ${step.name} (${step.conclusion || step.status})\n`);
      }
      emitText('\n--- Step Output ---\n');
      const logRes = await execBin(
        'gh',
        ['api', `repos/${repoSlug}/actions/jobs/${job.id}/logs`],
        workspacePath,
        45_000,
        signal,
      );
      if (signal.aborted) break;
      if (logRes.ok && logRes.stdout) {
        const cleaned = logRes.stdout.replace(/^\uFEFF/, '');
        emitText(`${cleaned}\n`);
      } else {
        ok = false;
        emitText(`Unable to fetch raw logs for job ${job.id}: ${logRes.stderr || 'empty response'}\n`, 'stderr');
      }
    }

    if (signal.aborted) {
      emitDeploy({
        streamId,
        workspacePath,
        kind: 'done',
        source: 'gh-run-log',
        label,
        runId,
        ok: false,
        exitCode: 130,
        durationMs: Date.now() - started,
        ts: new Date().toISOString(),
      });
      return;
    }

    emitDeploy({
      streamId,
      workspacePath,
      kind: 'done',
      source: 'gh-run-log',
      label,
      runId,
      ok,
      exitCode: ok ? 0 : 1,
      durationMs: Date.now() - started,
      ts: new Date().toISOString(),
    });
  } catch (error) {
    if (!signal.aborted) {
      emitText(`${error instanceof Error ? error.message : 'Failed to load logs'}\n`, 'stderr');
    }
    emitDeploy({
      streamId,
      workspacePath,
      kind: 'done',
      source: 'gh-run-log',
      label,
      runId,
      ok: false,
      exitCode: signal.aborted ? 130 : 1,
      durationMs: Date.now() - started,
      ts: new Date().toISOString(),
    });
  } finally {
    if (runningDeployControllers.get(key) === controller) {
      runningDeployControllers.delete(key);
    }
  }
}

function spawnGhChild(args: string[], workspacePath: string, env: Env): ChildProcess {
  const resolvedGh = process.platform === 'win32' ? (hostExecutable('gh', workspacePath, env) ?? 'gh') : 'gh';
  const launch = process.platform === 'win32'
    ? windowsLaunch(resolvedGh, args, env)
    : { bin: resolvedGh, args, windowsVerbatimArguments: undefined };
  return spawn(launch.bin, launch.args, {
    cwd: workspacePath,
    env,
    shell: false,
    detached: process.platform !== 'win32',
    ...(launch.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function hasValidGhRunTarget(
  repoSlug: string | undefined,
  runId: number | undefined,
): runId is number {
  return isValidRepoSlug(repoSlug) && typeof runId === 'number' && Number.isInteger(runId) && runId > 0;
}

export function startDeployLogStream(
  request: DeployLogRequest,
): { ok: boolean; streamId: string; error?: string } {
  const { workspacePath, kind } = request;
  const key = canonicalPath(workspacePath);
  stopDeployLogStream(workspacePath);

  const streamId = randomUUID();

  if (kind === 'gh-run-log') {
    if (!hasValidGhRunTarget(request.repoSlug, request.runId) || !isValidRepoSlug(request.repoSlug)) {
      return { ok: false, streamId, error: 'Invalid or missing repository slug or workflow run ID.' };
    }
    const controller = new AbortController();
    runningDeployControllers.set(key, controller);
    void streamGhRunLogsViaApi(
      workspacePath,
      request.repoSlug,
      request.runId,
      request.failedOnly === true,
      streamId,
      controller,
    );
    return { ok: true, streamId };
  }

  let child: ChildProcess;
  let label = '';
  const spawnEnv: Env = {
    ...runtimeEnvSync(),
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
  };

  if (kind === 'gh-run-watch') {
    if (!hasValidGhRunTarget(request.repoSlug, request.runId) || !isValidRepoSlug(request.repoSlug)) {
      return { ok: false, streamId, error: 'Invalid or missing repository slug or workflow run ID.' };
    }
    const args = ['run', 'watch', String(request.runId), '-R', request.repoSlug, '--interval', '3'];
    label = `gh run watch ${request.runId}`;
    child = spawnGhChild(args, workspacePath, spawnEnv);
  } else if (kind === 'gh-run-rerun') {
    if (!hasValidGhRunTarget(request.repoSlug, request.runId) || !isValidRepoSlug(request.repoSlug)) {
      return { ok: false, streamId, error: 'Invalid or missing repository slug or workflow run ID.' };
    }
    const args = ['run', 'rerun', String(request.runId), '-R', request.repoSlug];
    label = `gh run rerun ${request.runId}`;
    child = spawnGhChild(args, workspacePath, spawnEnv);
  } else {
    const cmd = request.command?.trim() ?? '';
    if (!cmd) {
      return { ok: false, streamId, error: 'Please enter a deploy command first.' };
    }
    label = cmd;
    child = spawn(cmd, {
      cwd: workspacePath,
      env: spawnEnv,
      shell: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }

  runningDeployStreams.set(key, child);
  const started = Date.now();
  let settled = false;
  let hasOutput = false;

  emitDeploy({
    streamId,
    workspacePath,
    kind: 'start',
    source: kind,
    label,
    ...(request.runId ? { runId: request.runId } : {}),
    ts: new Date().toISOString(),
  });

  const timeoutTimer = setTimeout(() => {
    killChildTree(child);
    finish(124, '\n[Log stream timed out after 180s]\n');
  }, 180_000);

  const finish = (exitCode: number, tail?: string) => {
    if (settled) return;
    settled = true;
    clearTimeout(timeoutTimer);
    if (runningDeployStreams.get(key) === child) {
      runningDeployStreams.delete(key);
    }
    if (kind === 'gh-run-rerun' && exitCode === 0 && !hasOutput && request.runId && request.repoSlug) {
      emitDeploy({
        streamId,
        workspacePath,
        kind: 'chunk',
        source: kind,
        stream: 'stdout',
        chunk: `Requested re-run of workflow #${request.runId} on ${request.repoSlug}. Refreshing status...\n`,
        runId: request.runId,
        ts: new Date().toISOString(),
      });
    }
    if (tail) {
      emitDeploy({
        streamId,
        workspacePath,
        kind: 'chunk',
        source: kind,
        stream: 'stderr',
        chunk: tail,
        ...(request.runId ? { runId: request.runId } : {}),
        ts: new Date().toISOString(),
      });
    }
    emitDeploy({
      streamId,
      workspacePath,
      kind: 'done',
      source: kind,
      label,
      ...(request.runId ? { runId: request.runId } : {}),
      ok: exitCode === 0,
      exitCode,
      durationMs: Date.now() - started,
      ts: new Date().toISOString(),
    });
  };

  child.stdout?.on('data', (buf: Buffer) => {
    hasOutput = true;
    emitDeploy({
      streamId,
      workspacePath,
      kind: 'chunk',
      source: kind,
      stream: 'stdout',
      chunk: buf.toString('utf8'),
      ...(request.runId ? { runId: request.runId } : {}),
      ts: new Date().toISOString(),
    });
  });

  child.stderr?.on('data', (buf: Buffer) => {
    hasOutput = true;
    emitDeploy({
      streamId,
      workspacePath,
      kind: 'chunk',
      source: kind,
      stream: 'stderr',
      chunk: buf.toString('utf8'),
      ...(request.runId ? { runId: request.runId } : {}),
      ts: new Date().toISOString(),
    });
  });

  child.on('error', (err) => {
    finish(1, `${err.message}\n`);
  });

  child.on('close', (code) => {
    finish(typeof code === 'number' ? code : 1);
  });

  return { ok: true, streamId };
}
