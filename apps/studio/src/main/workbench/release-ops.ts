import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import type {
  DeployLogRequest,
  DeployStreamEvent,
  ReleaseCommitItem,
  ReleaseOverviewResult,
  ReleaseTagRequest,
  ReleaseTagResult,
  ReleaseWorkflowRun,
} from '@studio/events';
import { runtimeEnvSync } from '../env/shell-env.js';
import { repoRoot } from '../workspace/git.js';

const execFileAsync = promisify(execFile);

type DeployStreamListener = (event: DeployStreamEvent) => void;

const runningDeployStreams = new Map<string, ChildProcess>();
let deployListener: DeployStreamListener = () => {};

export function setDeployStreamListener(listener: DeployStreamListener): void {
  deployListener = listener;
}

function emitDeploy(event: DeployStreamEvent): void {
  deployListener(event);
}

export function parseGithubRepoSlug(remoteUrl: string): string | undefined {
  const trimmed = remoteUrl.trim();
  if (!trimmed) return undefined;
  const httpsMatch = /^https?:\/\/(?:www\.)?github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(trimmed);
  if (httpsMatch && httpsMatch[1] && httpsMatch[2]) {
    return `${httpsMatch[1]}/${httpsMatch[2]}`;
  }
  const sshMatch = /^git@github\.com:([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(trimmed);
  if (sshMatch && sshMatch[1] && sshMatch[2]) {
    return `${sshMatch[1]}/${sshMatch[2]}`;
  }
  const sshProtoMatch = /^ssh:\/\/git@github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(trimmed);
  if (sshProtoMatch && sshProtoMatch[1] && sshProtoMatch[2]) {
    return `${sshProtoMatch[1]}/${sshProtoMatch[2]}`;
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

async function execBin(
  bin: string,
  args: string[],
  cwd: string,
  timeoutMs = 20_000,
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      cwd,
      env: {
        ...runtimeEnvSync(),
        GIT_TERMINAL_PROMPT: '0',
        GCM_INTERACTIVE: 'never',
      },
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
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
    execBin('git', ['rev-parse', '--abbrev-ref', 'HEAD'], root),
    execBin('git', ['remote', 'get-url', 'origin'], root),
    execBin('git', ['rev-list', '--left-right', '--count', '@{u}...HEAD'], root),
    execBin('git', ['log', '-n', '8', '--pretty=format:%h%x1f%s%x1f%cr%x1f%an%x1f%D'], root),
    execBin('git', ['tag', '--sort=-creatordate'], root),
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
  const created = await execBin('git', tagArgs, root);
  if (!created.ok) {
    return { ok: false, error: created.stderr || 'Failed to create tag.' };
  }

  if (request.push) {
    const pushed = await execBin('git', ['push', 'origin', validated.tag], root, 45_000);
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

function killChildTree(child: ChildProcess): void {
  if (process.platform !== 'win32' && child.pid) {
    try {
      process.kill(-child.pid, 'SIGTERM');
      return;
    } catch {
      // Fall back to direct child kill if not a process group leader.
    }
  }
  try {
    child.kill('SIGTERM');
  } catch {
    // Already exited.
  }
}

export function stopDeployLogStream(workspacePath: string): boolean {
  const key = resolve(workspacePath);
  const child = runningDeployStreams.get(key);
  if (!child) return false;
  runningDeployStreams.delete(key);
  killChildTree(child);
  return true;
}

export function stopAllDeployLogs(): void {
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
): Promise<void> {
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
    );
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
      );
      if (logRes.ok && logRes.stdout) {
        const cleaned = logRes.stdout.replace(/^\uFEFF/, '');
        emitText(`${cleaned}\n`);
      } else {
        ok = false;
        emitText(`Unable to fetch raw logs for job ${job.id}: ${logRes.stderr || 'empty response'}\n`, 'stderr');
      }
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
    emitText(`${error instanceof Error ? error.message : 'Failed to load logs'}\n`, 'stderr');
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
  }
}

export function startDeployLogStream(
  request: DeployLogRequest,
): { ok: boolean; streamId: string; error?: string } {
  const { workspacePath, kind } = request;
  const key = resolve(workspacePath);
  stopDeployLogStream(workspacePath);

  const streamId = randomUUID();

  if (kind === 'gh-run-log') {
    if (!request.repoSlug || !request.runId || !Number.isFinite(request.runId)) {
      return { ok: false, streamId, error: 'Missing repository slug or workflow run ID.' };
    }
    void streamGhRunLogsViaApi(
      workspacePath,
      request.repoSlug,
      request.runId,
      request.failedOnly === true,
      streamId,
    );
    return { ok: true, streamId };
  }

  let child: ChildProcess;
  let label = '';

  if (kind === 'gh-run-watch') {
    if (!request.repoSlug || !request.runId || !Number.isFinite(request.runId)) {
      return { ok: false, streamId, error: 'Missing repository slug or workflow run ID.' };
    }
    const args = ['run', 'watch', String(request.runId), '-R', request.repoSlug, '--interval', '3'];
    label = `gh run watch ${request.runId}`;
    child = spawn('gh', args, {
      cwd: workspacePath,
      env: {
        ...runtimeEnvSync(),
        GIT_TERMINAL_PROMPT: '0',
        GCM_INTERACTIVE: 'never',
      },
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } else if (kind === 'gh-run-rerun') {
    if (!request.repoSlug || !request.runId || !Number.isFinite(request.runId)) {
      return { ok: false, streamId, error: 'Missing repository slug or workflow run ID.' };
    }
    const args = ['run', 'rerun', String(request.runId), '-R', request.repoSlug];
    label = `gh run rerun ${request.runId}`;
    child = spawn('gh', args, {
      cwd: workspacePath,
      env: {
        ...runtimeEnvSync(),
        GIT_TERMINAL_PROMPT: '0',
        GCM_INTERACTIVE: 'never',
      },
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } else {
    const cmd = request.command?.trim() ?? '';
    if (!cmd) {
      return { ok: false, streamId, error: 'Please enter a deploy command first.' };
    }
    label = cmd;
    child = spawn(cmd, {
      cwd: workspacePath,
      env: {
        ...runtimeEnvSync(),
        GIT_TERMINAL_PROMPT: '0',
        GCM_INTERACTIVE: 'never',
      },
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
