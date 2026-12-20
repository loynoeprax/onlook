import { MAX_PROJECT_TABS, type TabSummary } from '@studio/events';

export interface ProjectTabsSummary {
  openCount: number;
  maxTabs: number;
  atLimit: boolean;
  workingCount: number;
  byWorkspacePath: Map<string, TabSummary>;
}

function normalizeWorkspaceKey(workspacePath: string): string {
  return workspacePath.trim().replace(/[\\/]+$/u, '');
}

export function summarizeProjectTabs(tabs: readonly TabSummary[]): ProjectTabsSummary {
  const byWorkspacePath = new Map<string, TabSummary>();
  let openCount = 0;
  let workingCount = 0;

  for (const tab of tabs) {
    if (tab.purpose !== 'project') continue;
    openCount += 1;
    if (tab.isWorking || tab.status === 'working') {
      workingCount += 1;
    }
    if (tab.workspacePath) {
      byWorkspacePath.set(normalizeWorkspaceKey(tab.workspacePath), tab);
    }
  }

  return {
    openCount,
    maxTabs: MAX_PROJECT_TABS,
    atLimit: openCount >= MAX_PROJECT_TABS,
    workingCount,
    byWorkspacePath,
  };
}

export function findProjectTab(
  summary: ProjectTabsSummary,
  workspacePath: string,
): TabSummary | undefined {
  return summary.byWorkspacePath.get(workspacePath) ?? summary.byWorkspacePath.get(normalizeWorkspaceKey(workspacePath));
}

/**
 * Collapses ugly relative escapes like `File ../../../../../../tmp/verify/01.png`
 * into compact readable labels like `File /tmp/…/01.png` while leaving normal
 * project-relative paths untouched.
 */
export function formatBuildStepTitle(raw: string): string {
  return raw.replace(/(?:\.\.\/){2,}([^\s"'`]+)/gu, (_match, rest: string) => {
    const cleaned = rest.replace(/^\/+/, '');
    const parts = cleaned.split('/').filter(Boolean);
    if (parts.length <= 2) return `/${cleaned}`;
    return `/${parts[0]}/…/${parts[parts.length - 1]}`;
  });
}
