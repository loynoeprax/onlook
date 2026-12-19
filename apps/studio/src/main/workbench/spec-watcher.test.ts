import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SpecChangedEvent } from '@studio/events';
import { validateGithubRepoName } from './git-ops.js';
import { ensureSpecWatcher, stopAllSpecWatchers } from './spec-watcher.js';

const tempDirs: string[] = [];

afterEach(() => {
  stopAllSpecWatchers();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('validateGithubRepoName & spec-watcher', () => {
  it('accepts valid repo names and rejects path traversal or unsafe names', () => {
    expect(validateGithubRepoName('cal-demo-2')).toEqual({ ok: true, name: 'cal-demo-2' });
    expect(validateGithubRepoName('my_app.web')).toEqual({ ok: true, name: 'my_app.web' });
    expect(validateGithubRepoName('../escape').ok).toBe(false);
    expect(validateGithubRepoName('foo/bar').ok).toBe(false);
    expect(validateGithubRepoName('repo.git').ok).toBe(false);
    expect(validateGithubRepoName('bad name').ok).toBe(false);
  });

  it('emits debounced SpecChangedEvent when spec.json is updated on disk', async () => {
    const ws = mkdtempSync(join(tmpdir(), 'onlook-spec-watch-'));
    tempDirs.push(ws);
    const taskDir = join(ws, '.onlook', 'specs', 'task-alpha');
    mkdirSync(taskDir, { recursive: true });
    writeFileSync(join(taskDir, 'spec.json'), '{"version":1}', 'utf8');

    const received: SpecChangedEvent[] = [];
    ensureSpecWatcher(ws, (ev) => {
      received.push(ev);
    });

    await new Promise((r) => setTimeout(r, 80));
    writeFileSync(join(taskDir, 'spec.json'), '{"version":2}', 'utf8');
    writeFileSync(join(taskDir, 'brief.md'), '# updated', 'utf8');

    await new Promise((r) => setTimeout(r, 380));
    expect(received.length).toBeGreaterThanOrEqual(1);
    expect(received[0]?.workspacePath).toBe(ws);
    expect(received[0]?.taskId).toBe('task-alpha');
  });
});
