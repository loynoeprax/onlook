import { describe, expect, it } from 'bun:test';
import {
  isValidRepoSlug,
  parseGhRunsJson,
  parseGithubRepoSlug,
  parseGitLogLines,
  validateTagName,
} from './release-ops.js';

describe('release-ops pure parsers & validators', () => {
  it('parses GitHub HTTPS and SSH remotes into owner/repo slugs', () => {
    expect(parseGithubRepoSlug('https://github.com/loynoeprax/cal-demo.git')).toBe('loynoeprax/cal-demo');
    expect(parseGithubRepoSlug('git@github.com:loynoeprax/onlook.git')).toBe('loynoeprax/onlook');
    expect(parseGithubRepoSlug('https://gitlab.com/acme/demo.git')).toBeUndefined();
    expect(isValidRepoSlug('loynoeprax/onlook')).toBe(true);
    expect(isValidRepoSlug('../evil')).toBe(false);
    expect(isValidRepoSlug('owner/..')).toBe(false);
    expect(isValidRepoSlug('owner/repo/extra')).toBe(false);
  });

  it('validates SemVer/git tag names and rejects unsafe strings', () => {
    expect(validateTagName('v0.1.0')).toEqual({ ok: true, tag: 'v0.1.0' });
    expect(validateTagName('release-2026.12')).toEqual({ ok: true, tag: 'release-2026.12' });
    expect(validateTagName('../evil').ok).toBe(false);
    expect(validateTagName('bad tag').ok).toBe(false);
    expect(validateTagName('v1/2').ok).toBe(false);
  });

  it('parses gh workflow runs JSON and git log lines safely', () => {
    const runs = parseGhRunsJson(
      JSON.stringify([
        {
          databaseId: 50494446628,
          name: 'Deploy Pages',
          displayTitle: 'feat: ship calc',
          status: 'completed',
          conclusion: 'success',
          headBranch: 'main',
          event: 'push',
          url: 'https://github.com/loynoeprax/cal-demo/actions/runs/50494446628',
          createdAt: '2026-12-19T12:00:00Z',
          updatedAt: '2026-12-19T12:01:00Z',
        },
      ]),
    );
    expect(runs).toHaveLength(1);
    expect(runs[0]?.id).toBe(50494446628);
    expect(runs[0]?.conclusion).toBe('success');

    const commits = parseGitLogLines('3f5fae4\x1ffeat: ship calculator\x1f2 hours ago\x1fOnlook\x1fHEAD -> main');
    expect(commits).toEqual([
      {
        sha: '3f5fae4',
        subject: 'feat: ship calculator',
        relativeDate: '2 hours ago',
        author: 'Onlook',
        refs: 'HEAD -> main',
      },
    ]);
  });
});
