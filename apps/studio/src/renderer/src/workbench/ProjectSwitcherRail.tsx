import { useMemo, useState } from 'react';
import type { WorkbenchStage } from '@studio/events';
import { useProjectsStore } from '../projects/store.js';
import { useWorkspaceStore } from '../workspace/store.js';
import { openProject } from '../workspace/session.js';
import { useCanvasStore } from '../canvas/store.js';
import { useArtifactListing } from '../canvas/sample/listing.js';
import { useWorkbenchStore } from './store.js';
import './workbench.css';

const STAGE_SHORT_LABELS: Record<WorkbenchStage, string> = {
  demand: 'Req',
  design: 'Design',
  develop: 'Build',
  preview: 'Preview',
  test: 'Test',
  release: 'Release',
};

export function ProjectSwitcherRail(): React.JSX.Element {
  const isOpen = useWorkbenchStore((s) => s.projectsRailOpen);
  const toggleProjectsRail = useWorkbenchStore((s) => s.toggleProjectsRail);
  const openImportModal = useWorkbenchStore((s) => s.openImportModal);
  const openSettingsModal = useWorkbenchStore((s) => s.openSettingsModal);
  const setStage = useWorkbenchStore((s) => s.setStage);
  const profile = useWorkbenchStore((s) => s.profile);
  const selectTask = useWorkbenchStore((s) => s.selectTask);
  const createTask = useWorkbenchStore((s) => s.createTask);

  const workspaces = useProjectsStore((s) => s.workspaces);
  const currentWorkspace = useWorkspaceStore((s) => s.workspace);
  const { records: artifacts } = useArtifactListing();

  const [addingTask, setAddingTask] = useState(false);
  const [newTaskTitle, setNewTaskTitle] = useState('');

  const activePath = currentWorkspace?.workspacePath;
  const tasks = profile?.tasks ?? [];
  const activeTaskId = profile?.activeTaskId ?? tasks[0]?.id;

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

  const handleSelectProject = (workspacePath: string): void => {
    if (workspacePath === activePath) return;
    setAddingTask(false);
    void openProject(workspacePath);
  };

  const handleOpenSamples = (): void => {
    void setStage('design');
    useCanvasStore.getState().setRail('left', false);
    useCanvasStore.getState().setLeftPanelView('artifacts');
  };

  const handleCommitNewTask = async (): Promise<void> => {
    const trimmed = newTaskTitle.trim();
    if (!trimmed) {
      setAddingTask(false);
      return;
    }
    await createTask(trimmed);
    setNewTaskTitle('');
    setAddingTask(false);
  };

  /* Collapsed slim icon rail — 1 click to expand, import, view assets, or open settings */
  if (!isOpen) {
    const activeInitial = (currentWorkspace?.workspaceName || 'P').slice(0, 1).toUpperCase();
    return (
      <aside
        className="wb-rail wb-rail-collapsed"
        aria-label="Project Switcher (Collapsed)"
        data-testid="workbench-projects-rail"
        data-collapsed="true"
      >
        <div className="wb-rail-collapsed-top">
          <button
            type="button"
            className="wb-icon-btn"
            data-testid="wb-expand-rail-btn"
            onClick={toggleProjectsRail}
            title="Expand Projects & Tasks"
            aria-label="Expand Projects & Tasks"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect width="18" height="18" x="3" y="3" rx="2" />
              <path d="M9 3v18" />
              <path d="m14 9 3 3-3 3" />
            </svg>
          </button>
          <button
            type="button"
            className="wb-icon-btn"
            data-testid="wb-open-import-btn"
            onClick={openImportModal}
            title="Import Repository / New Project"
            aria-label="Import Repository / New Project"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 5v14M5 12h14" />
            </svg>
          </button>
          <button
            type="button"
            className="wb-rail-monogram"
            onClick={toggleProjectsRail}
            title={currentWorkspace?.workspaceName ?? 'Projects'}
          >
            {activeInitial}
          </button>
        </div>

        <div className="wb-rail-collapsed-foot">
          <button
            type="button"
            className="wb-icon-btn"
            onClick={handleOpenSamples}
            title={`Design Assets (${artifacts?.length ?? 0})`}
            aria-label="Design Assets"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 2 2 7l10 5 10-5-10-5Z" />
              <path d="m2 17 10 5 10-5" />
              <path d="m2 12 10 5 10-5" />
            </svg>
          </button>
          <button
            type="button"
            className="wb-icon-btn"
            onClick={() => openSettingsModal('ai')}
            title="AI & Project Settings"
            aria-label="AI & Project Settings"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
          </button>
        </div>
      </aside>
    );
  }

  return (
    <aside className="wb-rail" aria-label="Project Switcher" data-testid="workbench-projects-rail">
      <div className="wb-rail-head">
        <span className="wb-rail-title">Projects</span>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <button
            type="button"
            className="wb-btn-primary"
            style={{ height: 26, padding: '0 9px', fontSize: 11.5 }}
            data-testid="wb-open-import-btn"
            onClick={openImportModal}
          >
            + Import
          </button>
          <button
            type="button"
            className="wb-icon-btn"
            data-testid="wb-collapse-rail-btn"
            onClick={toggleProjectsRail}
            title="Collapse sidebar"
            aria-label="Collapse sidebar"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect width="18" height="18" x="3" y="3" rx="2" />
              <path d="M9 3v18" />
              <path d="m16 15-3-3 3-3" />
            </svg>
          </button>
        </div>
      </div>

      <div className="wb-rail-body">
        {groups.length === 0 ? (
          <div style={{ padding: '14px 8px', color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
            No projects yet. Click &ldquo;+ Import&rdquo; above to mount a local repo, clone from Git, or start an interactive demo.
          </div>
        ) : (
          groups.map((group) => (
            <div key={group.repoIdentity} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div className="wb-group-label">
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {group.name}
                </span>
                <span className="wb-mono">{group.projects.length}</span>
              </div>
              {group.projects.map((project) => {
                const isActive = project.workspacePath === activePath;
                return (
                  <div key={project.workspacePath} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <button
                      type="button"
                      className="wb-proj-btn"
                      data-active={isActive ? 'true' : undefined}
                      onClick={() => handleSelectProject(project.workspacePath)}
                      title={project.workspacePath}
                    >
                      <span className="wb-proj-name">{project.name}</span>
                      <span className="wb-proj-meta">
                        <span className="wb-proj-branch">
                          {isActive ? `${tasks.length || 1} task${(tasks.length || 1) > 1 ? 's' : ''}` : 'Workspace'}
                        </span>
                        {isActive && <span className="wb-proj-tag">Active</span>}
                      </span>
                    </button>

                    {isActive && (
                      <div className="wb-task-tree" data-testid="wb-project-tasks">
                        <div className="wb-task-tree-head">
                          <span>Tasks</span>
                          <button
                            type="button"
                            className="wb-task-add-btn"
                            data-testid="wb-new-task-btn"
                            onClick={() => setAddingTask((v) => !v)}
                          >
                            + Task
                          </button>
                        </div>

                        {addingTask && (
                          <div style={{ display: 'flex', gap: 4 }}>
                            <input
                              className="wb-input"
                              style={{ height: 26, fontSize: 11.5, padding: '0 7px' }}
                              placeholder="Task title…"
                              value={newTaskTitle}
                              autoFocus
                              onChange={(e) => setNewTaskTitle(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') void handleCommitNewTask();
                                if (e.key === 'Escape') {
                                  setAddingTask(false);
                                  setNewTaskTitle('');
                                }
                              }}
                            />
                            <button
                              type="button"
                              className="wb-btn-primary"
                              style={{ height: 26, padding: '0 8px', fontSize: 11 }}
                              onClick={() => void handleCommitNewTask()}
                            >
                              Add
                            </button>
                          </div>
                        )}

                        {tasks.map((task) => {
                          const isCurrentTask = task.id === activeTaskId;
                          return (
                            <button
                              key={task.id}
                              type="button"
                              className="wb-task-item"
                              data-active={isCurrentTask ? 'true' : undefined}
                              onClick={() => void selectTask(task.id)}
                              title={`${task.title} · ${STAGE_SHORT_LABELS[task.stage]}`}
                            >
                              <span
                                className="wb-stage-dot"
                                style={{ background: isCurrentTask ? '#18181b' : '#a1a1aa' }}
                              />
                              <span className="wb-task-title">{task.title}</span>
                              <span className="wb-task-stage">{STAGE_SHORT_LABELS[task.stage]}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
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
