import { afterEach, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { WorkspaceCreated, WorkspaceSummary } from '@studio/events';
import { t } from '@studio/i18n';
import { Sidebar } from './Sidebar.js';
import { useWorkspaceStore } from '../workspace/store.js';
import { useProjectsStore } from '../projects/store.js';

afterEach(() => {
  useWorkspaceStore.getInitialState().workspace = null;
  useProjectsStore.getInitialState().workspaces = [];
});

it('shows the renamed project title before reopening and keeps it after reopening', () => {
  const workspace: WorkspaceCreated = {
    workspacePath: '/fixture/project',
    workspaceName: 'starter',
    branchName: 'fixture/starter',
    baseBranch: 'main',
    sourceRepoName: 'Project',
    sourcePath: '/fixture/source',
    sourceRepoRoot: '/fixture/source',
    repoIdentity: 'fixture',
    copiedEnvFiles: [],
    origin: 'blank',
  };
  const summary: WorkspaceSummary = {
    repoIdentity: 'fixture',
    name: 'Project',
    sourcePath: '/fixture/source',
    lastOpenedAt: '',
    archived: false,
    projects: [{
      workspacePath: workspace.workspacePath,
      name: 'Garden',
      editableName: 'Garden',
      displayName: 'Garden',
      branchName: 'fixture/garden',
      repoIdentity: 'fixture',
      lastOpenedAt: '',
      createdAt: '',
      missing: false,
      archived: false,
    }],
  };
  useWorkspaceStore.getInitialState().workspace = workspace;
  expect(renderToStaticMarkup(<Sidebar />)).toContain(t('sidebar.projectTitle.untitled'));

  useProjectsStore.getInitialState().workspaces = [summary];
  const renamed = renderToStaticMarkup(<Sidebar />);
  expect(renamed).toContain('Garden');
  expect(renamed).not.toContain(t('sidebar.projectTitle.untitled'));

  useWorkspaceStore.getInitialState().workspace = null;
  expect(renderToStaticMarkup(<Sidebar />)).not.toContain('Garden');
  useWorkspaceStore.getInitialState().workspace = { ...workspace, displayName: 'Garden', branchName: 'fixture/garden' };
  expect(renderToStaticMarkup(<Sidebar />)).toBe(renamed);

  useWorkspaceStore.getInitialState().workspace = { ...workspace, workspacePath: '/fixture/other' };
  const other = renderToStaticMarkup(<Sidebar />);
  expect(other).toContain(t('sidebar.projectTitle.untitled'));
  expect(other).not.toContain('Garden');
});

it('renders a unified single-row header without an inline branch subtitle', () => {
  const workspace: WorkspaceCreated = {
    workspacePath: '/fixture/project',
    workspaceName: 'teal-skylark',
    branchName: 'fixture/teal-skylark',
    baseBranch: 'main',
    sourceRepoName: 'Project',
    sourcePath: '/fixture/source',
    sourceRepoRoot: '/fixture/source',
    repoIdentity: 'blank/fixture',
    copiedEnvFiles: [],
    origin: 'blank',
  };
  delete (workspace as Partial<WorkspaceCreated>).branchName;
  useWorkspaceStore.getInitialState().workspace = workspace;
  const markup = renderToStaticMarkup(<Sidebar />);
  expect(markup).toContain(t('sidebar.projectTitle.untitled'));
  expect(markup).toContain('sidebar-project-title');
  expect(markup).toContain('aria-label="Collapse panel"');
  expect(markup).not.toContain('data-testid="sidebar-project-branch"');
  workspace.branchName = 'fixture/teal-skylark';
  const withBranch = renderToStaticMarkup(<Sidebar />);
  expect(withBranch).toContain(t('sidebar.projectTitle.untitled'));
  expect(withBranch).not.toContain('data-testid="sidebar-project-branch"');
  workspace.displayName = 'Landing Page';
  delete (workspace as Partial<WorkspaceCreated>).branchName;
  expect(renderToStaticMarkup(<Sidebar />)).toContain('Landing Page');
});
