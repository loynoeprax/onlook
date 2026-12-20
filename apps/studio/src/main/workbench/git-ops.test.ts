import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import {
  analyzeWorkspaceDiff,
  attachCheckpointTurnId,
  createTurnCheckpoint,
  getWorkspaceFileDiff,
  importCustomRepository,
  inspectRepository,
  revertTurnCheckpoint,
  starterIndexHtml,
  validateGitBranchName,
} from './git-ops.js';
import { getWorkbenchProfile, listCheckpoints, saveWorkbenchProfile } from './store.js';
import { formatSpecContextForTurn, getLivingSpec, saveLivingSpec } from './spec-store.js';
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

  test('seeds clean unlocked starter spec without prompt pollution, backs up corrupt spec.json, and formats locked context', () => {
    const dir = makeTempGitRepo();
    try {
      const fresh = getLivingSpec({ workspacePath: dir, taskId: 'task-clean', taskTitle: 'Counter Demo' });
      expect(fresh.thesis.locked).toBe(false);
      expect(fresh.items).toEqual([]);
      expect(fresh.entities).toEqual([]);
      expect(fresh.techDecisions ?? []).toEqual([]);
      expect(JSON.stringify(fresh)).not.toContain('SessionState');
      expect(JSON.stringify(fresh)).not.toContain('Transactional Outbox');
      expect(formatSpecContextForTurn(fresh)).toBe('');
      expect(formatSpecContextForTurn(dir, 'task-clean')).toBe('');

      const specDir = join(dir, '.onlook', 'specs', 'task-default');
      mkdirSync(specDir, { recursive: true });
      writeFileSync(join(specDir, 'spec.json'), '{ broken json !!!');

      const recovered = getLivingSpec({ workspacePath: dir, taskId: 'task-default', taskTitle: 'Main Task' });
      const backups = readdirSync(specDir).filter((f) => f.startsWith('spec.corrupt-'));
      expect(backups.length).toBe(1);
      expect(recovered.thesis.mark).toContain('Recovered malformed spec.json');
      expect(formatSpecContextForTurn(dir, 'task-default')).toContain('User Redline Annotations');

      saveLivingSpec(dir, {
        ...recovered,
        version: 2,
        items: [
          {
            id: 'it-locked-1',
            facet: 'brief',
            label: 'Objective',
            text: 'Keep zero external runtime dependencies.',
            locked: true,
            struck: false,
          },
        ],
        techDecisions: [
          {
            id: 'td-arch',
            facet: 'arch',
            topic: 'State Ownership',
            question: 'Where does counter state live?',
            impact: 'Keeps component predictable.',
            options: [{ id: 'local', label: 'Local State', summary: 'Keep state inside component' }],
            selectedOptionId: 'local',
            locked: true,
            struck: false,
          },
        ],
      });

      const turnContext = formatSpecContextForTurn(dir, 'task-default');
      expect(turnContext).toContain('[Active Living Spec — Main Task');
      expect(turnContext).toContain('Locked Invariants');
      expect(turnContext).toContain('Locked Blueprint Decisions');
    } finally {
      stopAllSpecWatchers();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('treats small package.json and index.html edits as non-risk info while warning on >=25 deletions, file removal, or Blueprint Read-Only edits', async () => {
    const dir = makeTempGitRepo();
    try {
      const pkgLines = [
        '{',
        '  "name": "demo",',
        '  "version": "0.1.0",',
        ...Array.from({ length: 40 }, (_, i) => `  "field${i}": "${i}",`),
        '  "private": true',
        '}',
      ].join('\n');
      const htmlLines = [
        '<!doctype html>',
        '<html>',
        '  <head><title>Demo</title></head>',
        '  <body>',
        '    <h1>Hello</h1>',
        '    <p>Line A</p>',
        '    <p>Line B</p>',
        '  </body>',
        '</html>',
      ].join('\n');
      mkdirSync(join(dir, 'src', 'legacy'), { recursive: true });
      writeFileSync(join(dir, 'package.json'), `${pkgLines}\n`);
      writeFileSync(join(dir, 'index.html'), `${htmlLines}\n`);
      writeFileSync(join(dir, 'src', 'legacy', 'ledger.ts'), 'export const rate = 1;\n');
      execFileSync('git', ['add', '-A'], { cwd: dir });
      execFileSync('git', ['commit', '-m', 'seed protected files'], { cwd: dir });

      // Routine +4 / -2 edits in package.json and index.html -> non-risk (hasRisk: false)
      const updatedPkg = pkgLines
        .replace('  "field0": "0",\n  "field1": "1",', '  "field0": "updated",\n  "extraA": "1",\n  "extraB": "2",\n  "extraC": "3",');
      const updatedHtml = htmlLines.replace(
        '    <p>Line A</p>\n    <p>Line B</p>',
        '    <p>Line 1</p>\n    <p>Line 2</p>\n    <p>Line 3</p>\n    <p>Line 4</p>',
      );
      writeFileSync(join(dir, 'package.json'), `${updatedPkg}\n`);
      writeFileSync(join(dir, 'index.html'), `${updatedHtml}\n`);

      const routineReport = await analyzeWorkspaceDiff(dir);
      expect(routineReport.hasRisk).toBe(false);
      const pkgEntry = routineReport.files.find((f) => f.path === 'package.json');
      const htmlEntry = routineReport.files.find((f) => f.path === 'index.html');
      expect(pkgEntry?.status).toBe('ok');
      expect(pkgEntry?.reason).toBe('Protected entry/config updated; review diff before shipping');
      expect(htmlEntry?.status).toBe('ok');
      expect(htmlEntry?.reason).toBe('Protected entry/config updated; review diff before shipping');

      // Heavy deletion (>= 25 deleted lines, with replacements so it is warning rather than >35% net shrink blocked)
      const heavyDeletedPkg = [
        '{',
        '  "name": "demo",',
        '  "version": "0.2.0",',
        ...Array.from({ length: 26 }, (_, i) => `  "replacement${i}": "${i}",`),
        ...Array.from({ length: 14 }, (_, i) => `  "field${i + 26}": "${i + 26}",`),
        '  "private": true',
        '}',
      ].join('\n');
      writeFileSync(join(dir, 'package.json'), `${heavyDeletedPkg}\n`);
      const heavyReport = await analyzeWorkspaceDiff(dir);
      expect(heavyReport.hasRisk).toBe(true);
      expect(heavyReport.files.find((f) => f.path === 'package.json')?.status).toBe('warning');

      // Deleted protected file (even with < 25 lines) -> warning (hasRisk: true)
      writeFileSync(join(dir, 'package.json'), `${pkgLines}\n`);
      rmSync(join(dir, 'index.html'));
      const deletedReport = await analyzeWorkspaceDiff(dir);
      expect(deletedReport.hasRisk).toBe(true);
      const deletedHtml = deletedReport.files.find((f) => f.path === 'index.html');
      expect(deletedHtml?.status).toBe('warning');
      expect(deletedHtml?.reason).toBe('Protected entry/route/config has heavy deletions or was removed');

      // Restore index.html and configure Blueprint Read-Only module prefix
      writeFileSync(join(dir, 'index.html'), `${htmlLines}\n`);
      const spec = getLivingSpec({ workspacePath: dir, taskId: 'task-default', taskTitle: 'Main Task' });
      saveLivingSpec(dir, {
        ...spec,
        blocks: [
          {
            id: 'module-table',
            facet: 'arch',
            kind: 'table',
            title: 'Module Ownership',
            columns: ['Module / Path', 'Ownership'],
            rows: [
              { id: 'r1', cells: ['src/legacy/', 'Read-Only'], locked: true, struck: false },
            ],
            locked: true,
            struck: false,
          },
        ],
      });
      writeFileSync(join(dir, 'src', 'legacy', 'ledger.ts'), 'export const rate = 2;\n');
      const roReport = await analyzeWorkspaceDiff(dir);
      expect(roReport.hasRisk).toBe(true);
      const roEntry = roReport.files.find((f) => f.path === 'src/legacy/ledger.ts');
      expect(roEntry?.status).toBe('warning');
      expect(roEntry?.reason).toBe('Modified Blueprint Read-Only module; review carefully');
    } finally {
      stopAllSpecWatchers();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('provides bounded inline file diffs, rejects path traversal, and brands starter template as SeaOtter Ready', async () => {
    const dir = makeTempGitRepo();
    try {
      expect((await getWorkspaceFileDiff({ workspacePath: dir, filePath: '' })).ok).toBe(false);
      expect((await getWorkspaceFileDiff({ workspacePath: dir, filePath: '../outside.ts' })).ok).toBe(false);
      expect((await getWorkspaceFileDiff({ workspacePath: dir, filePath: '/etc/passwd' })).ok).toBe(false);
      expect((await getWorkspaceFileDiff({ workspacePath: dir, filePath: 'bad\0file.ts' })).ok).toBe(false);

      writeFileSync(join(dir, 'untracked.txt'), 'alpha\nbeta\n');
      const untrackedDiff = await getWorkspaceFileDiff({ workspacePath: dir, filePath: 'untracked.txt' });
      expect(untrackedDiff.ok).toBe(true);
      expect(untrackedDiff.truncated).toBe(false);
      expect(untrackedDiff.diff).toBe('+ alpha\n+ beta');

      const hugeUntracked = Array.from({ length: 260 }, (_, i) => `row-${i}`).join('\n');
      writeFileSync(join(dir, 'large-untracked.txt'), `${hugeUntracked}\n`);
      const cappedDiff = await getWorkspaceFileDiff({ workspacePath: dir, filePath: 'large-untracked.txt' });
      expect(cappedDiff.ok).toBe(true);
      expect(cappedDiff.truncated).toBe(true);
      expect(cappedDiff.diff.split('\n').length).toBe(220);

      const html = starterIndexHtml('counter-app', '');
      expect(html).toContain('SeaOtter Ready');
      expect(html).not.toContain('Onlook');
    } finally {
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

      const abortedController = new AbortController();
      abortedController.abort();
      const abortedCp = await createTurnCheckpoint(dir, 'aborted-cp', { signal: abortedController.signal });
      expect(abortedCp.ok).toBe(false);

      expect(attachCheckpointTurnId(dir, cp.checkpoint.id, 'turn-42')).toBe(true);
      expect(listCheckpoints(dir).find((item) => item.id === cp.checkpoint.id)?.turnId).toBe('turn-42');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('refuses checkpoint when git status fails on a dirty tree and uses HEAD only when verified clean', async () => {
    const dir = makeTempGitRepo();
    try {
      const headSha = execFileSync('git', ['rev-parse', '--verify', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();

      // Verified clean tree anchors directly to HEAD.
      const cleanCp = await createTurnCheckpoint(dir, 'verified-clean');
      expect(cleanCp.ok).toBe(true);
      if (cleanCp.ok) {
        expect(cleanCp.checkpoint.ref).toBe(headSha);
        expect(cleanCp.checkpoint.dirtyFiles).toBe(0);
      }

      // Dirty tree (modified tracked file + pre-existing untracked file) with failing git status.
      writeFileSync(join(dir, 'App.tsx'), 'export const userWork = true;\n');
      writeFileSync(join(dir, 'new-user-file.txt'), 'keep me\n');
      const beforeRefs = execFileSync('git', ['for-each-ref', 'refs/onlook/checkpoints'], { cwd: dir, encoding: 'utf8' });

      const failedCp = await createTurnCheckpoint(dir, 'status-failed', {
        runGitImpl: async (cwd, args, timeoutMs, extraEnv, signal) => {
          if (args[0] === 'status') {
            return { ok: false, stdout: '', stderr: 'simulated status failure', rawStdout: '' };
          }
          // Delegate non-status calls to real git so HEAD verification works.
          try {
            const stdout = execFileSync('git', args, {
              cwd,
              env: { ...process.env, ...extraEnv },
              encoding: 'utf8',
              timeout: timeoutMs,
              ...(signal ? {} : {}),
            });
            return { ok: true, stdout: stdout.trim(), stderr: '', rawStdout: stdout };
          } catch (error) {
            return { ok: false, stdout: '', stderr: String(error), rawStdout: '' };
          }
        },
      });
      expect(failedCp.ok).toBe(false);
      if (!failedCp.ok) {
        expect(failedCp.error).toContain('simulated status failure');
      }

      const afterRefs = execFileSync('git', ['for-each-ref', 'refs/onlook/checkpoints'], { cwd: dir, encoding: 'utf8' });
      expect(afterRefs).toBe(beforeRefs);
      expect(readFileSync(join(dir, 'App.tsx'), 'utf8')).toBe('export const userWork = true;\n');
      expect(readFileSync(join(dir, 'new-user-file.txt'), 'utf8')).toBe('keep me\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('scopes subdir checkpoint revert, aborts on ls-tree failure, fixes non-git detection, and preserves existing profile on repeat import', async () => {
    // 1. Non-git directory detection and worktree refusal
    const plainDir = mkdtempSync(join(tmpdir(), 'onlook-nongit-'));
    try {
      const inspected = await inspectRepository(plainDir);
      expect(inspected.ok).toBe(true);
      if (inspected.ok) expect(inspected.isGitRepo).toBe(false);

      const refusedWorktree = await importCustomRepository({
        source: 'local',
        pathOrUrl: plainDir,
        branch: '',
        mode: 'worktree',
      });
      expect(refusedWorktree.ok).toBe(false);
    } finally {
      rmSync(plainDir, { recursive: true, force: true });
    }

    // 2. Monorepo subdir revert isolation + ls-tree failure abort + repeat import profile preservation
    const repo = makeTempGitRepo();
    try {
      mkdirSync(join(repo, 'apps', 'web'), { recursive: true });
      mkdirSync(join(repo, 'apps', 'sibling'), { recursive: true });
      writeFileSync(join(repo, 'apps', 'web', 'page.ts'), 'export const page = "v1";\n');
      writeFileSync(join(repo, 'apps', 'sibling', 'keep.ts'), 'export const keep = "v1";\n');
      execFileSync('git', ['add', '-A'], { cwd: repo });
      execFileSync('git', ['commit', '-m', 'monorepo layout'], { cwd: repo });

      const subDir = join(repo, 'apps', 'web');
      const cp = await createTurnCheckpoint(subDir, 'subdir-cp');
      expect(cp.ok).toBe(true);
      if (!cp.ok) return;

      writeFileSync(join(subDir, 'page.ts'), 'export const page = "v2";\n');
      writeFileSync(join(subDir, 'added-in-web.ts'), 'export const drop = true;\n');
      writeFileSync(join(repo, 'apps', 'sibling', 'keep.ts'), 'export const keep = "sibling-edit";\n');
      writeFileSync(join(repo, 'apps', 'sibling', 'added-in-sibling.ts'), 'export const keepNew = true;\n');

      // Single-file revert must abort instead of deleting when ls-tree fails.
      const abortedSingle = await revertTurnCheckpoint(
        { workspacePath: subDir, checkpointId: cp.checkpoint.id, filePath: 'page.ts' },
        {
          runGitImpl: async (_cwd, args) => {
            if (args[0] === 'ls-tree') return { ok: false, stdout: '', stderr: 'simulated timeout', rawStdout: '' };
            return { ok: true, stdout: '', stderr: '', rawStdout: '' };
          },
        },
      );
      expect(abortedSingle.ok).toBe(false);
      expect(existsSync(join(subDir, 'page.ts'))).toBe(true);
      expect(readFileSync(join(subDir, 'page.ts'), 'utf8')).toBe('export const page = "v2";\n');

      // Full revert on apps/web must leave apps/sibling completely untouched.
      const subRevert = await revertTurnCheckpoint({ workspacePath: subDir, checkpointId: cp.checkpoint.id });
      expect(subRevert.ok).toBe(true);
      expect(readFileSync(join(subDir, 'page.ts'), 'utf8')).toBe('export const page = "v1";\n');
      expect(existsSync(join(subDir, 'added-in-web.ts'))).toBe(false);
      expect(readFileSync(join(repo, 'apps', 'sibling', 'keep.ts'), 'utf8')).toBe('export const keep = "sibling-edit";\n');
      expect(readFileSync(join(repo, 'apps', 'sibling', 'added-in-sibling.ts'), 'utf8')).toBe('export const keepNew = true;\n');

      // Existing clone target with mismatched remote must fail.
      const cloneParent = mkdtempSync(join(tmpdir(), 'onlook-clone-mismatch-'));
      try {
        mkdirSync(join(cloneParent, 'demo'), { recursive: true });
        writeFileSync(join(cloneParent, 'demo', 'file.txt'), 'existing');
        const mismatch = await importCustomRepository({
          source: 'git-url',
          pathOrUrl: 'https://github.com/example/demo.git',
          cloneDir: cloneParent,
          branch: 'main',
          mode: 'in-place',
        });
        expect(mismatch.ok).toBe(false);
      } finally {
        rmSync(cloneParent, { recursive: true, force: true });
      }

      // Repeat local import preserves existing tasks & acceptanceCriteria.
      const existing = getWorkbenchProfile(subDir);
      saveWorkbenchProfile({
        ...existing,
        tasks: [
          {
            id: 'task-custom',
            title: 'Keep Me',
            stage: 'test',
            requirementSummary: 'Custom summary',
            acceptanceCriteria: [{ id: 'ac-1', text: 'Stay intact', target: 'both', status: 'passed' }],
            updatedAt: new Date().toISOString(),
          },
        ],
        activeTaskId: 'task-custom',
      });
      const reimported = await importCustomRepository({
        source: 'local',
        pathOrUrl: subDir,
        branch: '',
        mode: 'in-place',
      });
      expect(reimported.ok).toBe(true);
      const after = getWorkbenchProfile(subDir);
      expect(after.activeTaskId).toBe('task-custom');
      expect(after.tasks?.[0]?.title).toBe('Keep Me');
      expect(after.acceptanceCriteria?.[0]?.id).toBe('ac-1');
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
