import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { analyzeWorkspaceDiff, createTurnCheckpoint, revertTurnCheckpoint, validateGitBranchName } from './git-ops.js';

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
});
