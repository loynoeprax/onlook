import { describe, expect, it } from 'bun:test';
import { MAX_PROJECT_TABS, type TabSummary } from '@studio/events';
import {
  findProjectTab,
  formatBuildStepTitle,
  summarizeProjectTabs,
} from './projectTabsSummary.js';

describe('projectTabsSummary helpers', () => {
  it('counts only project tabs, detects the 9-tab cap, tracks running tabs, and matches normalized paths', () => {
    const tabs: TabSummary[] = [
      { id: 'home', name: 'Projects', purpose: 'projects' },
      ...Array.from({ length: MAX_PROJECT_TABS }, (_, idx) => ({
        id: `t-${idx}`,
        name: `Project ${idx}`,
        purpose: 'project' as const,
        workspacePath: `/work/proj-${idx}/`,
        ...(idx === 1 ? { isWorking: true } : {}),
        ...(idx === 2 ? { status: 'working' as const } : {}),
      })),
    ];

    const summary = summarizeProjectTabs(tabs);
    expect(summary.openCount).toBe(MAX_PROJECT_TABS);
    expect(summary.maxTabs).toBe(MAX_PROJECT_TABS);
    expect(summary.atLimit).toBe(true);
    expect(summary.workingCount).toBe(2);
    expect(findProjectTab(summary, '/work/proj-1')?.id).toBe('t-1');
    expect(findProjectTab(summary, '/work/proj-1/')?.id).toBe('t-1');
    expect(findProjectTab(summary, '/work/missing')).toBeUndefined();
  });

  it('collapses repeated ../ escapes while leaving normal project paths untouched', () => {
    expect(formatBuildStepTitle('File ../../../../../../tmp/webhook-verify/01-desktop.png')).toBe(
      'File /tmp/…/01-desktop.png',
    );
    expect(formatBuildStepTitle('../../../../tmp/a.png')).toBe('/tmp/a.png');
    expect(formatBuildStepTitle('File src/main.js')).toBe('File src/main.js');
  });
});
