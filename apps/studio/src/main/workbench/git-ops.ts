import { exec, execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import type {
  BranchSwitchRequest,
  BranchSwitchResult,
  CheckpointCreateResult,
  CheckpointRevertRequest,
  CheckpointRevertResult,
  DiffGuardFile,
  DiffGuardReport,
  GitBranchInfo,
  RepoImportCustomRequest,
  RepoImportCustomResult,
  RepoInspectResult,
  TurnCheckpoint,
  VerifyRunRequest,
  VerifyRunResult,
  WorkbenchCommitRequest,
  WorkbenchCommitResult,
  WorkspaceCreated,
} from '@studio/events';
import { userEnvSync } from '../env/shell-env.js';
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
  getWorkbenchProfile,
  pushCheckpoint,
  saveWorkbenchProfile,
} from './store.js';

const execFileAsync = promisify(execFile);
const execAsync = promisify(exec);

const PROTECTED_PATTERNS: readonly RegExp[] = [
  /(^|\/)(App|main|index)\.(tsx?|jsx?)$/i,
  /(^|\/)(routes?|router)\.(tsx?|jsx?)$/i,
  /(^|\/)(auth|permission|tenant|security)[^/]*\.(tsx?|jsx?)$/i,
  /(^|\/)api\/[^/]+\.(tsx?|jsx?)$/i,
  /(^|\/)(package\.json|pnpm-lock\.yaml|bun\.lock|tsconfig(\.[^.]+)?\.json|vite\.config\.[^/]+)$/i,
];

function isProtectedPath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/');
  return PROTECTED_PATTERNS.some((pattern) => pattern.test(normalized));
}

async function runGit(cwd: string, args: string[], timeoutMs = 20_000): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync('git', args, {
      cwd,
      env: userEnvSync() ?? process.env,
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
    });
    return { ok: true, stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      stdout: (err.stdout ?? '').trim(),
      stderr: (err.stderr ?? err.message ?? 'git 命令执行失败').trim(),
    };
  }
}

function detectPackageCommands(dir: string): { devCommand: string; verifyCommand: string } {
  const pkgPath = join(dir, 'package.json');
  const pm = existsSync(join(dir, 'bun.lock')) || existsSync(join(dir, 'bun.lockb'))
    ? 'bun'
    : existsSync(join(dir, 'pnpm-lock.yaml'))
      ? 'pnpm'
      : 'npm';
  const runPrefix = pm === 'npm' ? 'npm run' : `${pm} run`;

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
    '/home/desktop/platform/.stitch/DESIGN.md',
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

export async function readGitBranchInfo(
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
  if (!trimmed) return { ok: false, error: '请输入本地仓库路径或 Git 仓库地址。' };

  const isUrl = /^(https?:\/\/|git@|ssh:\/\/)/i.test(trimmed);
  if (isUrl) {
    const lsRemote = await runGit(homedir(), ['ls-remote', '--heads', trimmed], 25_000);
    if (!lsRemote.ok) {
      return { ok: false, error: `无法访问远程仓库：${lsRemote.stderr || '请检查网络与 Git 凭据'}` };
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

  const expanded = trimmed.startsWith('~/') ? join(homedir(), trimmed.slice(2)) : resolve(trimmed);
  if (!existsSync(expanded)) {
    return { ok: false, error: `目录不存在：${expanded}` };
  }
  const stat = statSync(expanded);
  if (!stat.isDirectory()) {
    return { ok: false, error: `路径不是目录：${expanded}` };
  }

  const root = await repoRoot(expanded);
  const effectiveRoot = root ?? expanded;
  const isGitRepo = root !== null;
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
  if (!trimmed) return { ok: false, error: '仓库路径或地址不能为空。' };

  let targetDir: string;
  if (request.source === 'git-url') {
    const repoName = repoNameFromRemoteUrl(trimmed) ?? (basename(trimmed).replace(/\.git$/i, '') || 'repository');
    const parentDir = request.cloneDir?.trim()
      ? resolve(request.cloneDir.trim().replace(/^~\//, `${homedir()}/`))
      : join(homedir(), 'Projects');
    mkdirSync(parentDir, { recursive: true });
    targetDir = join(parentDir, repoName);
    if (!existsSync(targetDir)) {
      const cloneArgs = ['clone'];
      if (request.branch.trim()) cloneArgs.push('-b', request.branch.trim());
      cloneArgs.push(trimmed, targetDir);
      const cloned = await runGit(parentDir, cloneArgs, 120_000);
      if (!cloned.ok) {
        return { ok: false, error: `克隆仓库失败：${cloned.stderr}` };
      }
    }
  } else {
    targetDir = trimmed.startsWith('~/') ? join(homedir(), trimmed.slice(2)) : resolve(trimmed);
    if (!existsSync(targetDir)) {
      return { ok: false, error: `本地目录不存在：${targetDir}` };
    }
  }

  const detectedRoot = await repoRoot(targetDir);
  const gitRoot = detectedRoot ?? targetDir;
  const remote = detectedRoot ? await defaultRemote(gitRoot) : null;
  const url = remote ? await remoteUrl(gitRoot, remote) : undefined;
  const repoIdentity = repoIdentityFromRemoteUrl(url ?? gitRoot);
  const sourceRepoName = (url ? repoNameFromRemoteUrl(url) : undefined) ?? basename(targetDir);
  const displayName = request.displayName?.trim() || basename(targetDir);
  const chosenBranch = request.branch.trim() || 'main';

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
      return { ok: false, error: `创建隔离 Worktree 失败：${'stderr' in wt ? String(wt.stderr) : '请检查 Git 状态'}` };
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
    // In-place mode: switch to chosen branch if needed (only when clean or already on it)
    let activeBranch = chosenBranch;
    if (detectedRoot) {
      const info = await readGitBranchInfo(gitRoot, 'in-place');
      if (info.current !== chosenBranch) {
        const sw = await switchBranchInRepo({ workspacePath: targetDir, branch: chosenBranch });
        if (!sw.ok) {
          return { ok: false, error: `切换到分支 ${chosenBranch} 失败：${sw.error}` };
        }
        activeBranch = sw.branch;
      } else {
        activeBranch = info.current;
      }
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
  const profile = saveWorkbenchProfile(
    defaultProfileFor(workspace.workspacePath, {
      stage: 'demand',
      designWritePolicy: request.designWritePolicy ?? (detectedRoot ? 'sandbox' : 'free'),
      designSpecPath: request.designSpecPath?.trim() || detectDesignSpec(workspace.workspacePath) || '',
      devCommand: request.devCommand?.trim() || commands.devCommand,
      verifyCommand: request.verifyCommand?.trim() || commands.verifyCommand,
    }),
  );

  return { ok: true, workspace: existing ?? workspace, profile };
}

export async function switchBranchInRepo(request: BranchSwitchRequest): Promise<BranchSwitchResult> {
  const { workspacePath, branch, createIfMissing } = request;
  const target = branch.trim();
  if (!target) return { ok: false, error: '分支名称不能为空。' };

  const root = await repoRoot(workspacePath);
  if (!root) return { ok: false, error: '当前项目目录不是 Git 仓库。' };

  const localCheck = await runGit(root, ['show-ref', '--verify', '--quiet', `refs/heads/${target}`]);
  if (localCheck.ok) {
    const sw = await runGit(root, ['checkout', target]);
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

  return { ok: false, error: `未找到分支：${target}` };
}

export async function createTurnCheckpoint(workspacePath: string, label: string): Promise<CheckpointCreateResult> {
  const root = await repoRoot(workspacePath);
  if (!root) {
    return { ok: false, error: '当前项目未初始化 Git，无法生成快照。' };
  }
  const status = await runGit(root, ['status', '--porcelain']);
  const dirtyFiles = status.ok && status.stdout ? status.stdout.split('\n').filter(Boolean).length : 0;

  // `git stash create` creates a commit-like tree object without mutating HEAD, index, working tree, or stash list.
  const stash = await runGit(root, ['stash', 'create', `studio-checkpoint:${label}`]);
  let ref = stash.ok && stash.stdout ? stash.stdout : '';
  if (!ref) {
    const head = await runGit(root, ['rev-parse', 'HEAD']);
    if (!head.ok || !head.stdout) {
      return { ok: false, error: '当前仓库尚无提交记录，无法创建快照。' };
    }
    ref = head.stdout;
  }

  const checkpoint: TurnCheckpoint = {
    id: randomUUID(),
    workspacePath,
    ref,
    label: label.trim() || '对话前自动快照',
    createdAt: new Date().toISOString(),
    dirtyFiles,
  };
  pushCheckpoint(checkpoint);
  return { ok: true, checkpoint };
}

export async function revertTurnCheckpoint(request: CheckpointRevertRequest): Promise<CheckpointRevertResult> {
  const root = await repoRoot(request.workspacePath);
  if (!root) return { ok: false, error: '当前目录不是 Git 仓库。' };

  const checkpoint = findCheckpoint(request.workspacePath, request.checkpointId);
  if (!checkpoint) return { ok: false, error: '未找到对应的快照记录。' };

  const args = request.filePath
    ? ['checkout', checkpoint.ref, '--', request.filePath]
    : ['checkout', checkpoint.ref, '--', '.'];
  const res = await runGit(root, args);
  if (!res.ok) {
    return { ok: false, error: `还原快照失败：${res.stderr}` };
  }
  return { ok: true, restored: request.filePath ?? '全部已追踪文件' };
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
      summary: '非 Git 仓库，跳过代码防误删分析。',
    };
  }

  const head = await runGit(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const branch = head.ok ? head.stdout : 'main';
  const numstat = await runGit(root, ['diff', '--numstat', 'HEAD']);
  const lines = numstat.ok && numstat.stdout ? numstat.stdout.split('\n').filter(Boolean) : [];
  const files: DiffGuardFile[] = [];

  for (const line of lines) {
    const [rawAdd, rawDel, ...pathParts] = line.split('\t');
    const filePath = pathParts.join('\t').trim();
    if (!filePath) continue;
    const added = rawAdd === '-' ? 0 : Number.parseInt(rawAdd ?? '0', 10) || 0;
    const deleted = rawDel === '-' ? 0 : Number.parseInt(rawDel ?? '0', 10) || 0;

    let totalLines = 0;
    const showRes = await runGit(root, ['show', `HEAD:${filePath}`]);
    if (showRes.ok && showRes.stdout) {
      totalLines = showRes.stdout.split('\n').length;
    }

    const deletedRatio = totalLines > 0 ? deleted / totalLines : 0;
    const isProtected = isProtectedPath(filePath);
    const isHeavyShrink =
      (deleted >= 60 && deleted > added * 1.5) ||
      (totalLines >= 40 && deletedRatio >= 0.35 && deleted > added * 1.4);

    let status: DiffGuardFile['status'] = 'ok';
    let reason: string | undefined;
    if (isProtected && isHeavyShrink) {
      status = 'blocked';
      reason = `受保护核心文件大幅删减（删除 ${deleted} 行，占比 ${Math.round(deletedRatio * 100)}%），疑似覆盖既有业务逻辑`;
    } else if (isHeavyShrink) {
      status = 'warning';
      reason = `文件净删减较大（删除 ${deleted} 行 / 新增 ${added} 行），请确认未误删既有前端逻辑`;
    } else if (isProtected && deleted > 0) {
      status = 'warning';
      reason = '修改了受保护的入口/路由/配置类核心文件，请复核 Diff';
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

  const riskCount = files.filter((file) => file.status !== 'ok').length;
  const summary = riskCount > 0
    ? `检测到 ${riskCount} 个文件存在大幅删减或核心入口改动，建议复核或一键回滚。`
    : files.length > 0
      ? `共改动 ${files.length} 个文件，未发现异常大面积删除。`
      : '当前工作区干净，无未提交改动。';

  return {
    workspacePath,
    branch,
    inspectedAt,
    files,
    hasRisk: riskCount > 0,
    summary,
  };
}

export async function runWorkspaceVerify(request: VerifyRunRequest): Promise<VerifyRunResult> {
  const profile = getWorkbenchProfile(request.workspacePath);
  const command = request.command?.trim() || profile.verifyCommand.trim() || 'npx tsc --noEmit';
  const started = Date.now();
  try {
    const { stdout, stderr } = await execAsync(command, {
      cwd: request.workspacePath,
      env: userEnvSync() ?? process.env,
      timeout: 90_000,
      maxBuffer: 8 * 1024 * 1024,
    });
    return {
      ok: true,
      command,
      exitCode: 0,
      durationMs: Date.now() - started,
      output: [stdout, stderr].filter(Boolean).join('\n').trim() || '校验通过，无报错输出。',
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
  if (!root) return { ok: false, error: '当前项目不是 Git 仓库，无法提交。' };

  const message = request.message.trim();
  if (!message) return { ok: false, error: '请填写提交说明。' };

  const addRes = await runGit(root, ['add', '-A']);
  if (!addRes.ok) return { ok: false, error: `暂存变更失败：${addRes.stderr}` };

  const commitRes = await runGit(root, ['commit', '-m', message]);
  if (!commitRes.ok) {
    return { ok: false, error: commitRes.stderr || '无待提交改动或提交失败。' };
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
        error: `本地已提交 (${shaRes.stdout})，但推送远端失败：${pushRes.stderr}`,
      };
    }
  }

  return {
    ok: true,
    commitSha: shaRes.stdout,
    branch,
    message: request.push ? `已提交并推送到 origin/${branch} (${shaRes.stdout})` : `已提交到 ${branch} (${shaRes.stdout})`,
  };
}
