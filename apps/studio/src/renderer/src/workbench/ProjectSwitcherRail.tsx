import { Tooltip } from '@astryxdesign/core/Tooltip';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { TabsState, WorkbenchStage } from '@studio/events';
import {
  CloseSmallIcon,
  EditIcon,
  GlyphFolder,
  GlyphPlus,
  GlyphStageBuild,
  GlyphStageDesign,
  GlyphStagePreview,
  GlyphStageRelease,
  GlyphStageRequirements,
  GlyphStageTest,
} from '../icons/glyphs.js';
import {
  RailComponentsGlyph,
  RailLayersGlyph,
  RailMoonGlyph,
  RailNewGlyph,
  RailProjectsGlyph,
  RailSlidersGlyph,
  RailSunGlyph,
} from './RailGlyphs.js';
import { LogoMenu } from '../rail/LogoMenu.js';
import { RailFoot } from '../rail/RailFoot.js';
import { useProjectsStore } from '../projects/store.js';
import { useWorkspaceStore } from '../workspace/store.js';
import { openSettings, setSettingsArea } from '../settings/settingsDialogStore.js';
import { landProject, openProject } from '../workspace/session.js';
import { studio } from '../bridge.js';
import { useCanvasStore } from '../canvas/store.js';
import { isDirty, useCodeStore } from '../code/store.js';
import { useWorkbenchStore, type WorkbenchLeftTab } from './store.js';
import { findProjectTab, summarizeProjectTabs } from './projectTabsSummary.js';
import { readStudioTheme, toggleStudioTheme, type StudioThemeMode } from './theme.js';
import './workbench.css';

const STAGE_META: Record<WorkbenchStage, { label: string; Glyph: typeof GlyphStageRequirements }> = {
  demand: { label: 'Requirements', Glyph: GlyphStageRequirements },
  design: { label: 'Design', Glyph: GlyphStageDesign },
  develop: { label: 'Build', Glyph: GlyphStageBuild },
  preview: { label: 'Preview', Glyph: GlyphStagePreview },
  test: { label: 'Test', Glyph: GlyphStageTest },
  release: { label: 'Release', Glyph: GlyphStageRelease },
};

/**
 * Single unified vertical activity rail on the far left.
 * Merges Onlook's native rail (LogoMenu, Files, Samples, Help) with
 * Workbench navigation (Projects & Tasks, + Import, AI & Settings) so there is never a double rail.
 */
export function UnifiedActivityRail(): React.JSX.Element {
  const isDrawerOpen = useWorkbenchStore((s) => s.projectsRailOpen);
  const leftNavTab = useWorkbenchStore((s) => s.leftNavTab);
  const selectLeftNavTab = useWorkbenchStore((s) => s.selectLeftNavTab);
  const openImportModal = useWorkbenchStore((s) => s.openImportModal);
  const setStage = useWorkbenchStore((s) => s.setStage);
  const activeStage = useWorkbenchStore((s) => s.profile?.stage ?? 'design');
  const isInteract = useCanvasStore((s) => s.mode === 'interact');
  const [themeMode, setThemeMode] = useState<StudioThemeMode>(() => readStudioTheme());

  useEffect(() => {
    const sync = (event: Event) => {
      const custom = event as CustomEvent<StudioThemeMode>;
      if (custom.detail === 'light' || custom.detail === 'dark') {
        setThemeMode(custom.detail);
      } else {
        setThemeMode(readStudioTheme());
      }
    };
    window.addEventListener('seaotter-theme-change', sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener('seaotter-theme-change', sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  const handleTabClick = (tab: WorkbenchLeftTab): void => {
    if (tab === 'files' || tab === 'samples') {
      const targetView = tab === 'files' ? 'designs' : 'artifacts';
      useCanvasStore.getState().setLeftPanelView(targetView);
      if (activeStage !== 'design') {
        void setStage('design');
        useWorkbenchStore.setState({ leftNavTab: tab, projectsRailOpen: true });
        return;
      }
    }
    selectLeftNavTab(tab);
  };

  return (
    <nav
      className="wb-activity-rail"
      aria-label="Primary navigation"
      data-testid="canvas-rail"
    >
      <div className="wb-activity-top">
        <div className="wb-activity-logo">
          <LogoMenu />
        </div>
        <div className="wb-activity-divider" aria-hidden="true" />

        <Tooltip content={isDrawerOpen && leftNavTab === 'projects' ? 'Collapse Projects' : 'Projects & Tasks'} placement="end">
          <button
            type="button"
            className="wb-activity-icon-btn"
            data-active={isDrawerOpen && leftNavTab === 'projects' ? 'true' : undefined}
            data-testid="rail-view-projects"
            onClick={() => handleTabClick('projects')}
            aria-label="Projects & Tasks"
            aria-expanded={isDrawerOpen && leftNavTab === 'projects'}
          >
            {isDrawerOpen && leftNavTab === 'projects' && (
              <span className="wb-rail-breathe-dot" aria-hidden="true" />
            )}
            <RailProjectsGlyph size={18} />
          </button>
        </Tooltip>

        <Tooltip content={isDrawerOpen && leftNavTab === 'files' && activeStage === 'design' ? 'Collapse Pages & Files' : 'Pages & Design Files'} placement="end">
          <button
            type="button"
            className="wb-activity-icon-btn"
            data-active={isDrawerOpen && leftNavTab === 'files' && activeStage === 'design' ? 'true' : undefined}
            data-testid="rail-view-designs"
            onClick={() => handleTabClick('files')}
            aria-label="Pages & Design Files"
            aria-expanded={isDrawerOpen && leftNavTab === 'files' && activeStage === 'design'}
          >
            {isDrawerOpen && leftNavTab === 'files' && activeStage === 'design' && (
              <span className="wb-rail-breathe-dot" aria-hidden="true" />
            )}
            <RailLayersGlyph size={18} />
          </button>
        </Tooltip>

        <Tooltip content={isDrawerOpen && leftNavTab === 'samples' && activeStage === 'design' ? 'Collapse Assets & Samples' : 'Design Assets & Samples'} placement="end">
          <button
            type="button"
            className="wb-activity-icon-btn"
            data-active={isDrawerOpen && leftNavTab === 'samples' && activeStage === 'design' ? 'true' : undefined}
            data-testid="rail-view-artifacts"
            onClick={() => handleTabClick('samples')}
            aria-label="Design Assets & Samples"
            aria-expanded={isDrawerOpen && leftNavTab === 'samples' && activeStage === 'design'}
          >
            {isDrawerOpen && leftNavTab === 'samples' && activeStage === 'design' && (
              <span className="wb-rail-breathe-dot" aria-hidden="true" />
            )}
            <RailComponentsGlyph size={18} />
          </button>
        </Tooltip>

        <div className="wb-activity-divider" aria-hidden="true" />

        <Tooltip content="Import Repository or New Project" placement="end">
          <button
            type="button"
            className="wb-activity-icon-btn"
            data-testid="wb-rail-import-btn"
            onClick={() => openImportModal()}
            aria-label="Import Repository or New Project"
          >
            <RailNewGlyph size={18} />
          </button>
        </Tooltip>
      </div>

      <div className="wb-activity-foot">
        <div className="wb-activity-foot-div" aria-hidden="true" />
        <Tooltip content={themeMode === 'light' ? 'Switch to Dark Mode' : 'Switch to Light Mode'} placement="end">
          <button
            type="button"
            className="wb-activity-icon-btn"
            data-testid="wb-rail-theme-toggle"
            onClick={() => setThemeMode(toggleStudioTheme())}
            aria-label={themeMode === 'light' ? 'Switch to Dark Mode' : 'Switch to Light Mode'}
          >
            {themeMode === 'light' ? <RailMoonGlyph size={17} /> : <RailSunGlyph size={17} />}
          </button>
        </Tooltip>
        <Tooltip content="Settings" placement="end">
          <button
            type="button"
            className="wb-activity-icon-btn"
            data-testid="wb-open-settings-btn"
            onClick={() => {
              openSettings('sidebar');
              setSettingsArea(useWorkspaceStore.getState().workspace !== null ? 'project' : 'global');
            }}
            aria-label="Settings"
          >
            <RailSlidersGlyph size={17} />
          </button>
        </Tooltip>
        {!isInteract && <RailFoot />}
      </div>
    </nav>
  );
}

/**
 * Projects & Tasks content panel rendered inside the single collapsible left drawer.
 */
export function ProjectsDrawerPanel(): React.JSX.Element {
  const openImportModal = useWorkbenchStore((s) => s.openImportModal);
  const toggleProjectsRail = useWorkbenchStore((s) => s.toggleProjectsRail);
  const profile = useWorkbenchStore((s) => s.profile);
  const selectTask = useWorkbenchStore((s) => s.selectTask);
  const createTask = useWorkbenchStore((s) => s.createTask);
  const renameTask = useWorkbenchStore((s) => s.renameTask);
  const deleteTask = useWorkbenchStore((s) => s.deleteTask);

  const workspaces = useProjectsStore((s) => s.workspaces);
  const currentWorkspace = useWorkspaceStore((s) => s.workspace);

  const [addingTask, setAddingTask] = useState(false);
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [tabsState, setTabsState] = useState<TabsState | null>(null);
  const editingInputRef = useRef<HTMLInputElement | null>(null);
  const skipBlurCommitRef = useRef(false);

  useEffect(() => {
    let active = true;
    void studio()
      .tabsState()
      .then((next) => {
        if (active) setTabsState(next);
      })
      .catch(() => undefined);
    const off = studio().onTabsState((next) => {
      if (active) setTabsState(next);
    });
    return () => {
      active = false;
      off();
    };
  }, []);

  const tabSummary = useMemo(
    () => summarizeProjectTabs(tabsState?.tabs ?? []),
    [tabsState],
  );

  useEffect(() => {
    if (!editingTaskId) return;
    skipBlurCommitRef.current = false;
    const el = editingInputRef.current;
    if (el && document.activeElement !== el) {
      el.focus();
      el.select();
    }
  }, [editingTaskId]);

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
    const alreadyOpenInOtherTab = findProjectTab(tabSummary, workspacePath) !== undefined;
    const hasUnsavedCode = useCodeStore.getState().tabs.some(isDirty);
    if (hasUnsavedCode && !alreadyOpenInOtherTab) {
      const proceed = window.confirm(
        'You have unsaved code changes in this project. Switch projects and discard unsaved edits?',
      );
      if (!proceed) return;
    }
    setAddingTask(false);
    void openProject(workspacePath).then((opened) => {
      if (opened.kind === 'ready') {
        void landProject(opened.workspace);
      }
    });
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

  return (
    <div className="wb-drawer-panel" data-testid="workbench-projects-rail">
      <div className="wb-rail-head">
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <span className="wb-rail-title">Projects</span>
          {tabSummary.openCount > 0 && (
            <span
              className="wb-rail-tab-count wb-mono"
              data-testid="wb-rail-tab-count"
              data-limit={tabSummary.atLimit ? 'true' : undefined}
              title={
                tabSummary.atLimit
                  ? `Maximum ${String(tabSummary.maxTabs)} open tabs reached — close an open tab to create another`
                  : `${String(tabSummary.openCount)} of ${String(tabSummary.maxTabs)} project tabs open`
              }
            >
              {tabSummary.openCount}/{tabSummary.maxTabs}
            </span>
          )}
        </div>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
          <Tooltip content="Import Repository or New Project" placement="below">
            <button
              type="button"
              className="wb-icon-btn"
              data-testid="wb-open-import-btn"
              onClick={() => openImportModal()}
              aria-label="Import Repository or New Project"
            >
              <GlyphPlus mode="raw" size={15} color="inherit" />
            </button>
          </Tooltip>
          <Tooltip content="Collapse panel" placement="below">
            <button
              type="button"
              className="wb-icon-btn"
              data-testid="wb-collapse-projects-btn"
              onClick={toggleProjectsRail}
              aria-label="Collapse panel"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="m15 18-6-6 6-6" />
              </svg>
            </button>
          </Tooltip>
        </div>
      </div>

      <div className="wb-rail-body">
        {groups.length === 0 ? (
          <div style={{ padding: '14px 8px', color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
            No projects yet. Click &ldquo;+&rdquo; above to import a repository or start a project.
          </div>
        ) : (
          groups.map((group) => (
            <div key={group.repoIdentity} className="wb-proj-group">
              {group.projects.length > 1 && (
                <div className="wb-group-label">
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {group.name}
                  </span>
                  <span className="wb-mono">{group.projects.length}</span>
                </div>
              )}
              {group.projects.map((project) => {
                const isActive = project.workspacePath === activePath;
                const tabInfo = findProjectTab(tabSummary, project.workspacePath);
                const isBgWorking = !isActive && Boolean(tabInfo?.isWorking || tabInfo?.status === 'working');
                const isBgWaiting = !isActive && tabInfo?.status === 'waiting';
                const isBgDone = !isActive && tabInfo?.status === 'done';
                const canCloseTab = tabInfo !== undefined && tabSummary.openCount > 1;
                return (
                  <div key={project.workspacePath} className="wb-proj-entry">
                    <div className="wb-proj-row" data-active={isActive ? 'true' : undefined}>
                      <button
                        type="button"
                        className="wb-proj-row-main"
                        onClick={() => handleSelectProject(project.workspacePath)}
                        aria-current={isActive ? 'true' : undefined}
                      >
                        {isActive ? (
                          <span className="wb-breathe-dot" style={{ width: 6, height: 6 }} aria-hidden="true" />
                        ) : isBgWorking ? (
                          <span
                            className="wb-breathe-dot"
                            data-testid="wb-proj-bg-working"
                            style={{ width: 6, height: 6 }}
                            title="AI is running in this tab"
                            aria-label="AI is running in this tab"
                          />
                        ) : isBgWaiting ? (
                          <span
                            className="wb-proj-status-dot"
                            data-tone="waiting"
                            title="Waiting for attention"
                            aria-label="Waiting for attention"
                          />
                        ) : isBgDone ? (
                          <span
                            className="wb-proj-status-dot"
                            data-tone="done"
                            title="Completed in background"
                            aria-label="Completed in background"
                          />
                        ) : (
                          <span className="wb-proj-folder-icon" aria-hidden="true">
                            <GlyphFolder mode="raw" size={14} color="inherit" />
                          </span>
                        )}
                        <span className="wb-proj-name">{project.name}</span>
                      </button>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 1, flexShrink: 0 }}>
                        {isActive && (
                          <Tooltip content="New Task" placement="end">
                            <button
                              type="button"
                              className="wb-proj-add-task"
                              data-testid="wb-new-task-btn"
                              aria-label="New Task"
                              onClick={(e) => {
                                e.stopPropagation();
                                setAddingTask((v) => !v);
                              }}
                            >
                              <GlyphPlus mode="raw" size={13} color="inherit" />
                            </button>
                          </Tooltip>
                        )}
                        {canCloseTab && (
                          <Tooltip content="Close Open Tab" placement="end">
                            <button
                              type="button"
                              className="wb-proj-close-tab"
                              data-testid="wb-proj-close-tab"
                              aria-label={`Close tab for ${project.name}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                studio().closeTab(tabInfo.id);
                              }}
                            >
                              <CloseSmallIcon width={11} height={11} />
                            </button>
                          </Tooltip>
                        )}
                      </div>
                    </div>

                    {isActive && (
                      <div className="wb-task-tree" data-testid="wb-project-tasks">
                        {addingTask && (
                          <div style={{ display: 'flex', gap: 4, padding: '2px 0' }}>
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
                              className="wb-btn-secondary"
                              style={{ height: 26, padding: '0 8px', fontSize: 11 }}
                              onClick={() => void handleCommitNewTask()}
                            >
                              Add
                            </button>
                          </div>
                        )}

                        {tasks.map((task) => {
                          const isCurrentTask = task.id === activeTaskId;
                          const stageInfo = STAGE_META[task.stage];
                          const StageGlyph = stageInfo.Glyph;
                          if (editingTaskId === task.id) {
                            return (
                              <div key={task.id} style={{ display: 'flex', gap: 4, padding: '2px 0' }}>
                                <input
                                  ref={editingInputRef}
                                  className="wb-input"
                                  style={{ height: 24, fontSize: 11.5, padding: '0 7px' }}
                                  value={editingTitle}
                                  aria-label="Rename task"
                                  onChange={(e) => setEditingTitle(e.target.value)}
                                  onBlur={() => {
                                    if (skipBlurCommitRef.current) {
                                      skipBlurCommitRef.current = false;
                                      return;
                                    }
                                    const trimmed = editingTitle.trim();
                                    setEditingTaskId(null);
                                    if (trimmed && trimmed !== task.title) void renameTask(task.id, trimmed);
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      skipBlurCommitRef.current = true;
                                      const trimmed = editingTitle.trim();
                                      setEditingTaskId(null);
                                      if (trimmed && trimmed !== task.title) void renameTask(task.id, trimmed);
                                    } else if (e.key === 'Escape') {
                                      e.preventDefault();
                                      skipBlurCommitRef.current = true;
                                      setEditingTaskId(null);
                                    }
                                  }}
                                />
                              </div>
                            );
                          }
                          return (
                            <div
                              key={task.id}
                              style={{ display: 'flex', alignItems: 'center', gap: 2, minWidth: 0 }}
                            >
                              <button
                                type="button"
                                className="wb-task-item"
                                style={{ flex: '1 1 auto', minWidth: 0 }}
                                data-active={isCurrentTask ? 'true' : undefined}
                                onClick={() => void selectTask(task.id)}
                                onDoubleClick={() => {
                                  skipBlurCommitRef.current = false;
                                  setEditingTaskId(task.id);
                                  setEditingTitle(task.title);
                                }}
                              >
                                {isCurrentTask ? (
                                  <span className="wb-breathe-dot" style={{ width: 5.5, height: 5.5 }} aria-hidden="true" />
                                ) : (
                                  <span className="wb-stage-dot" style={{ width: 5, height: 5, background: '#a1a1aa' }} />
                                )}
                                <span className="wb-task-title">{task.title}</span>
                                <Tooltip content={`Stage: ${stageInfo.label}`} placement="end">
                                  <span className="wb-task-stage-icon" aria-label={`Stage: ${stageInfo.label}`}>
                                    <StageGlyph mode="raw" size={13} color="inherit" />
                                  </span>
                                </Tooltip>
                              </button>
                              <Tooltip content="Rename Task" placement="above">
                                <button
                                  type="button"
                                  className="wb-icon-btn"
                                  style={{ width: 20, height: 20, padding: 0, flexShrink: 0 }}
                                  aria-label={`Rename ${task.title}`}
                                  onClick={() => {
                                    skipBlurCommitRef.current = false;
                                    setEditingTaskId(task.id);
                                    setEditingTitle(task.title);
                                  }}
                                >
                                  <EditIcon width={11} height={11} />
                                </button>
                              </Tooltip>
                              {tasks.length > 1 && (
                                <Tooltip content="Remove Task" placement="above">
                                  <button
                                    type="button"
                                    className="wb-icon-btn"
                                    style={{ width: 20, height: 20, padding: 0, flexShrink: 0 }}
                                    aria-label={`Remove ${task.title}`}
                                    onClick={() => void deleteTask(task.id)}
                                  >
                                    <CloseSmallIcon width={11} height={11} />
                                  </button>
                                </Tooltip>
                              )}
                            </div>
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
    </div>
  );
}
