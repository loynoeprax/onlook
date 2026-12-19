import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import {
  analyzeWorkspaceDiff,
  createTurnCheckpoint,
  importCustomRepository,
  inspectRepository,
  revertTurnCheckpoint,
  validateGitBranchName,
} from './git-ops.js';
import { formatSpecContextForTurn, getLivingSpec } from './spec-store.js';
import { stopAllSpecWatchers } from './spec-watcher.js';

function makeTempGitRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'onlook-wb-guard-'));
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
  const appLines = Array.from({ length: 100 }, (_, i) => `export const line${i} = ${i};`).join('\n');
  writeFileSync(join(dir, 'App.tsx'), `${appLines}\n`);
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir });
  return dir;
}

describe('workbench code protection guard', () => {
  test('flags heavy shrinkage on protected App.tsx and restores via checkpoint', async () => {
    const dir = makeTempGitRepo();
    try {
      const cp = await createTurnCheckpoint(dir, 'before-ai-edit');
      expect(cp.ok).toBe(true);
      if (!cp.ok) return;

      // Simulate destructive overwrite wiping out 90% of App.tsx
      writeFileSync(join(dir, 'App.tsx'), 'export function App() { return <div>demo</div>; }\n');

      const report = await analyzeWorkspaceDiff(dir);
      expect(report.hasRisk).toBe(true);
      expect(report.files[0]?.status).toBe('blocked');

      // Revert single file via checkpoint
      const reverted = await revertTurnCheckpoint({
        workspacePath: dir,
        checkpointId: cp.checkpoint.id,
        filePath: 'App.tsx',
      });
      expect(reverted.ok).toBe(true);
      expect(readFileSync(join(dir, 'App.tsx'), 'utf8')).toContain('export const line99 = 99;');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('includes newly created untracked files in diff guard report', async () => {
    const dir = makeTempGitRepo();
    try {
      writeFileSync(join(dir, 'preview.html'), '<!doctype html>\n<html><body>ok</body></html>\n');
      const report = await analyzeWorkspaceDiff(dir);
      const entry = report.files.find((file) => file.path === 'preview.html');
      expect(entry).toBeDefined();
      expect(entry?.added).toBeGreaterThanOrEqual(2);
      expect(entry?.deleted).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('validates branch names and rejects unsafe option/ref patterns', () => {
    expect(validateGitBranchName('main')).toEqual({ ok: true, branch: 'main' });
    expect(validateGitBranchName('feat/mac-polish')).toEqual({ ok: true, branch: 'feat/mac-polish' });
    expect(validateGitBranchName('--orphan').ok).toBe(false);
    expect(validateGitBranchName('feat..bad').ok).toBe(false);
    expect(validateGitBranchName('bad branch').ok).toBe(false);
    expect(validateGitBranchName('refs.lock').ok).toBe(false);
  });

  test('snapshots untracked files and removes newly created post-checkpoint untracked files on undo', async () => {
    const dir = makeTempGitRepo();
    try {
      writeFileSync(join(dir, 'pre-existing-untracked.ts'), 'export const kept = 1;\n');
      const cp = await createTurnCheckpoint(dir, 'with-untracked');
      expect(cp.ok).toBe(true);
      if (!cp.ok) return;

      writeFileSync(join(dir, 'pre-existing-untracked.ts'), 'export const kept = 999;\n');
      writeFileSync(join(dir, 'ai-added-later.ts'), 'export const unwanted = true;\n');

      const reverted = await revertTurnCheckpoint({ workspacePath: dir, checkpointId: cp.checkpoint.id });
      expect(reverted.ok).toBe(true);
      expect(readFileSync(join(dir, 'pre-existing-untracked.ts'), 'utf8')).toBe('export const kept = 1;\n');
      expect(existsSync(join(dir, 'ai-added-later.ts'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('backs up corrupt spec.json without silent data loss and formats locked spec context for AI turns', () => {
    const dir = makeTempGitRepo();
    try {
      const specDir = join(dir, '.onlook', 'specs', 'task-default');
      mkdirSync(specDir, { recursive: true });
      writeFileSync(join(specDir, 'spec.json'), '{ broken json !!!');

      const recovered = getLivingSpec({ workspacePath: dir, taskId: 'task-default', taskTitle: 'Main Task' });
      const backups = readdirSync(specDir).filter((f) => f.startsWith('spec.corrupt-'));
      expect(backups.length).toBe(1);
      expect(recovered.thesis.mark).toContain('Recovered malformed spec.json');

      const turnContext = formatSpecContextForTurn(dir, 'task-default');
      expect(turnContext).toContain('[Active Living Spec — Main Task');
      expect(turnContext).toContain('Locked Invariants');
      expect(turnContext).toContain('Locked Blueprint Decisions');
    } finally {
      stopAllSpecWatchers();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('rejects URL and branch option-injection payloads in inspect/import', async () => {
    const leadingDashInspect = await inspectRepository('--upload-pack=evil');
    expect(leadingDashInspect.ok).toBe(false);

    const dashUrl = await importCustomRepository({
      source: 'git-url',
      pathOrUrl: '--upload-pack=evil',
      branch: 'main',
      mode: 'in-place',
    });
    expect(dashUrl.ok).toBe(false);

    const extProtocolUrl = await importCustomRepository({
      source: 'git-url',
      pathOrUrl: 'ext::sh -c evil',
      branch: 'main',
      mode: 'in-place',
    });
    expect(extProtocolUrl.ok).toBe(false);

    const fileProtocolUrl = await importCustomRepository({
      source: 'git-url',
      pathOrUrl: 'file:///test-home/repo.git',
      branch: 'main',
      mode: 'in-place',
    });
    expect(fileProtocolUrl.ok).toBe(false);

    const injectedBranch = await importCustomRepository({
      source: 'git-url',
      pathOrUrl: 'https://github.com/example/demo.git',
      branch: '--upload-pack=evil',
      mode: 'in-place',
    });
    expect(injectedBranch.ok).toBe(false);
  });

  test('anchors checkpoint refs, excludes node_modules, and reverts post-checkpoint directories without EISDIR', async () => {
    const dir = makeTempGitRepo();
    try {
      mkdirSync(join(dir, 'node_modules', 'demo-pkg'), { recursive: true });
      writeFileSync(join(dir, 'node_modules', 'demo-pkg', 'index.js'), 'module.exports = 1;\n');

      const cp = await createTurnCheckpoint(dir, 'dir-revert-check');
      expect(cp.ok).toBe(true);
      if (!cp.ok) return;

      const anchored = execFileSync(
        'git',
        ['rev-parse', '--verify', `refs/onlook/checkpoints/${cp.checkpoint.id}`],
        { cwd: dir, encoding: 'utf8' },
      ).trim();
      expect(anchored).toBe(cp.checkpoint.ref);

      const treeEntries = execFileSync(
        'git',
        ['ls-tree', '-r', '--name-only', cp.checkpoint.ref],
        { cwd: dir, encoding: 'utf8' },
      );
      expect(treeEntries).not.toContain('node_modules/');

      // Create post-checkpoint nested directories and single-path directory, plus replace a file with a directory
      mkdirSync(join(dir, 'src', 'new-feature'), { recursive: true });
      writeFileSync(join(dir, 'src', 'new-feature', 'Widget.tsx'), 'export const Widget = () => null;\n');
      mkdirSync(join(dir, 'single-added-dir'), { recursive: true });
      writeFileSync(join(dir, 'single-added-dir', 'extra.ts'), 'export const x = 1;\n');
      rmSync(join(dir, 'App.tsx'), { force: true });
      mkdirSync(join(dir, 'App.tsx'), { recursive: true });
      writeFileSync(join(dir, 'App.tsx', 'nested.ts'), 'export const conflict = true;\n');

      const singleDirRevert = await revertTurnCheckpoint({
        workspacePath: dir,
        checkpointId: cp.checkpoint.id,
        filePath: 'single-added-dir',
      });
      expect(singleDirRevert.ok).toBe(true);
      expect(existsSync(join(dir, 'single-added-dir'))).toBe(false);

      const fullRevert = await revertTurnCheckpoint({
        workspacePath: dir,
        checkpointId: cp.checkpoint.id,
      });
      expect(fullRevert.ok).toBe(true);
      expect(existsSync(join(dir, 'src'))).toBe(false);
      expect(readFileSync(join(dir, 'App.tsx'), 'utf8')).toContain('export const line99 = 99;');
      expect(existsSync(join(dir, 'node_modules', 'demo-pkg', 'index.js'))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
