import { useMemo } from 'react';
import { useProjectsStore } from '../projects/store.js';
import { useWorkspaceStore } from '../workspace/store.js';
import { openProject } from '../workspace/session.js';
import { useCanvasStore } from '../canvas/store.js';
import { useArtifactListing } from '../canvas/sample/listing.js';
import { useWorkbenchStore } from './store.js';
import './workbench.css';

export function ProjectSwitcherRail(): React.JSX.Element | null {
  const isOpen = useWorkbenchStore((s) => s.projectsRailOpen);
  const openImportModal = useWorkbenchStore((s) => s.openImportModal);
  const openSettingsModal = useWorkbenchStore((s) => s.openSettingsModal);
  const setStage = useWorkbenchStore((s) => s.setStage);
  const workspaces = useProjectsStore((s) => s.workspaces);
  const currentWorkspace = useWorkspaceStore((s) => s.workspace);
  const { records: artifacts } = useArtifactListing();

  const activePath = currentWorkspace?.workspacePath;

  const groups = useMemo(
    () =>
      workspaces
        .filter((ws) => !ws.archived)
        .map((ws) => ({
          ...ws,
          projects: ws.projects.filter((project) => !project.archived && !project.missing),
        }))
        .filter((ws) => ws.projects.length > 0),
    [workspaces],
  );

  if (!isOpen) return null;

  const handleSelectProject = (workspacePath: string): void => {
    if (workspacePath === activePath) return;
    void openProject(workspacePath);
  };

  const handleOpenSamples = (): void => {
    void setStage('design');
    useCanvasStore.getState().setRail('left', false);
    useCanvasStore.getState().setLeftPanelView('artifacts');
  };

  return (
    <aside className="wb-rail" aria-label="Project Switcher" data-testid="workbench-projects-rail">
      <div className="wb-rail-head">
        <span className="wb-rail-title">Projects</span>
        <button
          type="button"
          className="wb-btn-primary"
          data-testid="wb-open-import-btn"
          onClick={openImportModal}
        >
          + Import
        </button>
      </div>

      <div className="wb-rail-body">
        {groups.length === 0 ? (
          <div style={{ padding: '14px 8px', color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
            No projects yet. Click &ldquo;+ Import&rdquo; above to mount a local repo, clone from Git, or start an interactive demo.
          </div>
        ) : (
          groups.map((group) => (
            <div key={group.repoIdentity} style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <div className="wb-group-label">
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {group.name}
                </span>
                <span className="wb-mono">{group.projects.length}</span>
              </div>
              {group.projects.map((project) => {
                const isActive = project.workspacePath === activePath;
                return (
                  <button
                    key={project.workspacePath}
                    type="button"
                    className="wb-proj-btn"
                    data-active={isActive ? 'true' : undefined}
                    onClick={() => handleSelectProject(project.workspacePath)}
                    title={`${project.name} (${project.branchName || 'local'}) — ${project.workspacePath}`}
                  >
                    <span className="wb-proj-name">{project.name}</span>
                    <span className="wb-proj-meta">
                      <span className="wb-proj-branch">{project.branchName || 'local'}</span>
                      {isActive && <span className="wb-proj-tag">Active</span>}
                    </span>
                  </button>
                );
              })}
            </div>
          ))
        )}
      </div>

      <div className="wb-rail-foot">
        <button
          type="button"
          className="wb-foot-btn"
          onClick={handleOpenSamples}
          data-testid="wb-open-samples-btn"
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 2 2 7l10 5 10-5-10-5Z" />
              <path d="m2 17 10 5 10-5" />
              <path d="m2 12 10 5 10-5" />
            </svg>
            <span>Design Assets</span>
          </span>
          <span className="wb-mono">{artifacts?.length ?? 0}</span>
        </button>
        <button
          type="button"
          className="wb-foot-btn"
          onClick={() => openSettingsModal('ai')}
          data-testid="wb-open-settings-btn"
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
            <span>AI & Settings</span>
          </span>
          <span className="wb-stage-dot" style={{ background: '#059669' }} />
        </button>
      </div>
    </aside>
  );
}
