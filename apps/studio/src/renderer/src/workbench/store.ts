import { create } from 'zustand';
import type {
  DesignWritePolicy,
  DiffGuardReport,
  ProjectWorkbenchProfile,
  TurnCheckpoint,
  VerifyRunResult,
  WorkbenchStage,
  WorkbenchTask,
} from '@studio/events';
import { studio } from '../bridge.js';

export type WorkbenchLeftTab = 'projects' | 'files' | 'samples';
type WorkbenchBuildView = 'blueprint' | 'production' | 'code';
type WorkbenchImportTab = 'local' | 'git-url' | 'new-github' | 'blank';

export interface WorkbenchGlobalDefaults {
  workspaceRootDir: string;
  defaultVisibility: 'public' | 'private';
  defaultScaffold: 'web-starter' | 'empty';
  defaultWorkspaceMode: 'in-place' | 'worktree';
  defaultWritePolicy: DesignWritePolicy;
}

const WORKBENCH_DEFAULTS_STORAGE_KEY = 'seaotter.workbench.defaults.v1';

const DEFAULT_WORKBENCH_DEFAULTS: WorkbenchGlobalDefaults = {
  workspaceRootDir: '~/Projects',
  defaultVisibility: 'public',
  defaultScaffold: 'web-starter',
  defaultWorkspaceMode: 'in-place',
  defaultWritePolicy: 'sandbox',
};

function sanitizeWorkbenchDefaults(raw: unknown): WorkbenchGlobalDefaults {
  if (!raw || typeof raw !== 'object') return DEFAULT_WORKBENCH_DEFAULTS;
  const obj = raw as Record<string, unknown>;
  const rootRaw = typeof obj.workspaceRootDir === 'string' ? obj.workspaceRootDir.trim() : '';
  const visibility = obj.defaultVisibility === 'private' ? 'private' : 'public';
  const scaffold = obj.defaultScaffold === 'empty' ? 'empty' : 'web-starter';
  const workspaceMode = obj.defaultWorkspaceMode === 'worktree' ? 'worktree' : 'in-place';
  const writePolicy: DesignWritePolicy =
    obj.defaultWritePolicy === 'targeted' || obj.defaultWritePolicy === 'free'
      ? obj.defaultWritePolicy
      : 'sandbox';
  return {
    workspaceRootDir: rootRaw || DEFAULT_WORKBENCH_DEFAULTS.workspaceRootDir,
    defaultVisibility: visibility,
    defaultScaffold: scaffold,
    defaultWorkspaceMode: workspaceMode,
    defaultWritePolicy: writePolicy,
  };
}

function loadWorkbenchDefaults(): WorkbenchGlobalDefaults {
  if (typeof window === 'undefined') return DEFAULT_WORKBENCH_DEFAULTS;
  try {
    const raw = window.localStorage.getItem(WORKBENCH_DEFAULTS_STORAGE_KEY);
    if (!raw) return DEFAULT_WORKBENCH_DEFAULTS;
    return sanitizeWorkbenchDefaults(JSON.parse(raw));
  } catch {
    return DEFAULT_WORKBENCH_DEFAULTS;
  }
}

function saveWorkbenchDefaults(next: WorkbenchGlobalDefaults): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(WORKBENCH_DEFAULTS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota or sandbox errors
  }
}

interface WorkbenchStoreState {
  profile: ProjectWorkbenchProfile | null;
  defaults: WorkbenchGlobalDefaults;
  projectsRailOpen: boolean;
  leftNavTab: WorkbenchLeftTab;
  buildView: WorkbenchBuildView;
  importModalOpen: boolean;
  importModalInitialTab: WorkbenchImportTab;
  checkpoints: TurnCheckpoint[];
  diffReport: DiffGuardReport | null;
  verifyResult: VerifyRunResult | null;
  isVerifying: boolean;
  isLoading: boolean;
  lastError: string | null;

  reset: () => void;
  loadForProject: (workspacePath: string) => Promise<void>;
  setStage: (stage: WorkbenchStage) => Promise<void>;
  selectTask: (taskId: string) => Promise<void>;
  createTask: (title: string) => Promise<void>;
  renameTask: (taskId: string, title: string) => Promise<void>;
  deleteTask: (taskId: string) => Promise<void>;
  saveProfile: (patch: Partial<ProjectWorkbenchProfile>) => Promise<{ ok: true } | { ok: false; error: string }>;
  updateDefaults: (patch: Partial<WorkbenchGlobalDefaults>) => void;
  toggleProjectsRail: () => void;
  setProjectsRailOpen: (open: boolean) => void;
  selectLeftNavTab: (tab: WorkbenchLeftTab) => void;
  setBuildView: (view: WorkbenchBuildView) => void;
  openImportModal: (tab?: WorkbenchImportTab) => void;
  closeImportModal: () => void;
  refreshCheckpoints: (workspacePath?: string) => Promise<void>;
  refreshDiff: (workspacePath?: string) => Promise<void>;
  createCheckpoint: (label: string) => Promise<boolean>;
  revertCheckpoint: (checkpointId: string, filePath?: string) => Promise<{ ok: boolean; error?: string }>;
  runVerify: (command?: string) => Promise<VerifyRunResult | null>;
  clearError: () => void;
}

let loadProjectSeq = 0;

export const useWorkbenchStore = create<WorkbenchStoreState>()((set, get) => {
  const isCurrentProject = (seq: number, expectedPath: string): boolean =>
    seq === loadProjectSeq && get().profile?.workspacePath === expectedPath;

  return {
    profile: null,
    defaults: loadWorkbenchDefaults(),
    projectsRailOpen: true,
    leftNavTab: 'projects',
    buildView: 'blueprint',
    importModalOpen: false,
    importModalInitialTab: 'local',
    checkpoints: [],
    diffReport: null,
    verifyResult: null,
    isVerifying: false,
    isLoading: false,
    lastError: null,

    reset: () => {
      ++loadProjectSeq;
      set({
        profile: null,
        checkpoints: [],
        diffReport: null,
        verifyResult: null,
        isVerifying: false,
        isLoading: false,
        lastError: null,
      });
    },

    loadForProject: async (workspacePath) => {
      const seq = ++loadProjectSeq;
      if (get().profile?.workspacePath !== workspacePath) {
        set({
          profile: null,
          checkpoints: [],
          diffReport: null,
          verifyResult: null,
          isVerifying: false,
          isLoading: true,
          lastError: null,
        });
      } else {
        set({ isLoading: true, lastError: null });
      }
      try {
        const [profile, checkpoints, diffReport] = await Promise.all([
          studio().workbenchGetProfile({ workspacePath }),
          studio().workbenchListCheckpoints({ workspacePath }),
          studio().workbenchAnalyzeDiff({ workspacePath }),
        ]);
        if (seq !== loadProjectSeq) return;
        set({ profile, checkpoints, diffReport, isLoading: false, verifyResult: null });
      } catch (error) {
        if (seq !== loadProjectSeq) return;
        set({
          isLoading: false,
          lastError: error instanceof Error ? error.message : 'Failed to load workbench profile',
        });
      }
    },

    setStage: async (stage) => {
      const current = get().profile;
      if (!current) return;
      const seq = loadProjectSeq;
      const expectedPath = current.workspacePath;
      const now = new Date().toISOString();
      const tasks = (current.tasks ?? []).map((task) =>
        task.id === current.activeTaskId ? { ...task, stage, updatedAt: now } : task,
      );
      const optimistic: ProjectWorkbenchProfile = { ...current, stage, tasks };
      set(stage === 'preview' ? { profile: optimistic, projectsRailOpen: false } : { profile: optimistic });
      try {
        const saved = await studio().workbenchSaveProfile(optimistic);
        if (!isCurrentProject(seq, expectedPath)) return;
        set({ profile: saved });
        if (stage === 'develop' || stage === 'test' || stage === 'release') {
          void get().refreshDiff(saved.workspacePath);
          void get().refreshCheckpoints(saved.workspacePath);
        }
      } catch (error) {
        if (!isCurrentProject(seq, expectedPath)) return;
        set({ lastError: error instanceof Error ? error.message : 'Failed to save stage change' });
      }
    },

    selectTask: async (taskId) => {
      const current = get().profile;
      if (!current) return;
      const target = (current.tasks ?? []).find((task) => task.id === taskId);
      if (!target) return;
      const seq = loadProjectSeq;
      const expectedPath = current.workspacePath;
      const optimistic: ProjectWorkbenchProfile = {
        ...current,
        activeTaskId: target.id,
        stage: target.stage,
        requirementSummary: target.requirementSummary,
        acceptanceCriteria: target.acceptanceCriteria,
      };
      set({ profile: optimistic });
      try {
        const saved = await studio().workbenchSaveProfile(optimistic);
        if (!isCurrentProject(seq, expectedPath)) return;
        set({ profile: saved });
      } catch (error) {
        if (!isCurrentProject(seq, expectedPath)) return;
        set({ lastError: error instanceof Error ? error.message : 'Failed to switch task' });
      }
    },

    createTask: async (title) => {
      const current = get().profile;
      const trimmed = title.trim();
      if (!current || !trimmed) return;
      const seq = loadProjectSeq;
      const expectedPath = current.workspacePath;
      const now = new Date().toISOString();
      const task: WorkbenchTask = {
        id: `task-${Date.now().toString(36)}`,
        title: trimmed,
        stage: 'demand',
        requirementSummary: '',
        acceptanceCriteria: [],
        updatedAt: now,
      };
      const nextTasks = [...(current.tasks ?? []), task];
      const optimistic: ProjectWorkbenchProfile = {
        ...current,
        activeTaskId: task.id,
        tasks: nextTasks,
        stage: task.stage,
        requirementSummary: task.requirementSummary,
        acceptanceCriteria: task.acceptanceCriteria,
      };
      set({ profile: optimistic });
      try {
        const saved = await studio().workbenchSaveProfile(optimistic);
        if (!isCurrentProject(seq, expectedPath)) return;
        set({ profile: saved });
      } catch (error) {
        if (!isCurrentProject(seq, expectedPath)) return;
        set({ lastError: error instanceof Error ? error.message : 'Failed to create task' });
      }
    },

    renameTask: async (taskId, title) => {
      const current = get().profile;
      const trimmed = title.trim();
      if (!current || !trimmed) return;
      const seq = loadProjectSeq;
      const expectedPath = current.workspacePath;
      const prevTitle = (current.tasks ?? []).find((task) => task.id === taskId)?.title;
      const now = new Date().toISOString();
      const nextTasks = (current.tasks ?? []).map((task) =>
        task.id === taskId ? { ...task, title: trimmed, updatedAt: now } : task,
      );
      const optimistic: ProjectWorkbenchProfile = { ...current, tasks: nextTasks };
      set({ profile: optimistic });
      try {
        const saved = await studio().workbenchSaveProfile(optimistic);
        if (!isCurrentProject(seq, expectedPath)) return;
        set({ profile: saved });
        const probeTitle = `__unseeded_spec_probe_${Date.now().toString(36)}__`;
        const spec = await studio().workbenchGetSpec({
          workspacePath: expectedPath,
          taskId,
          taskTitle: probeTitle,
          createIfMissing: false,
        });
        if (!isCurrentProject(seq, expectedPath)) return;
        const existedOnDisk = spec.title !== probeTitle && Boolean(spec.updatedAt);
        if (existedOnDisk && (!prevTitle || spec.title === prevTitle || spec.title === 'Main Task')) {
          await studio().workbenchSaveSpec({
            workspacePath: expectedPath,
            spec: { ...spec, title: trimmed },
          });
        }
      } catch (error) {
        if (!isCurrentProject(seq, expectedPath)) return;
        set({ lastError: error instanceof Error ? error.message : 'Failed to rename task' });
      }
    },

    deleteTask: async (taskId) => {
      const current = get().profile;
      if (!current) return;
      const remaining = (current.tasks ?? []).filter((task) => task.id !== taskId);
      if (remaining.length === 0) return;
      const seq = loadProjectSeq;
      const expectedPath = current.workspacePath;
      const nextActive = remaining.find((task) => task.id === current.activeTaskId) ?? remaining[0]!;
      const optimistic: ProjectWorkbenchProfile = {
        ...current,
        activeTaskId: nextActive.id,
        tasks: remaining,
        stage: nextActive.stage,
        requirementSummary: nextActive.requirementSummary,
        acceptanceCriteria: nextActive.acceptanceCriteria,
      };
      set({ profile: optimistic });
      try {
        const saved = await studio().workbenchSaveProfile(optimistic);
        if (!isCurrentProject(seq, expectedPath)) return;
        set({ profile: saved });
      } catch (error) {
        if (!isCurrentProject(seq, expectedPath)) return;
        set({ lastError: error instanceof Error ? error.message : 'Failed to remove task' });
      }
    },

    saveProfile: async (patch) => {
      const current = get().profile;
      if (!current) return { ok: false, error: 'No active project profile.' };
      const seq = loadProjectSeq;
      const expectedPath = current.workspacePath;
      const previousProfile = current;
      const now = new Date().toISOString();
      const merged: ProjectWorkbenchProfile = { ...current, ...patch };
      const tasks = (merged.tasks ?? []).map((task) =>
        task.id === merged.activeTaskId
          ? {
              ...task,
              stage: patch.stage ?? task.stage,
              requirementSummary: patch.requirementSummary ?? task.requirementSummary,
              acceptanceCriteria: patch.acceptanceCriteria ?? task.acceptanceCriteria,
              updatedAt: now,
            }
          : task,
      );
      const next: ProjectWorkbenchProfile = { ...merged, tasks };
      set({ profile: next });
      try {
        const saved = await studio().workbenchSaveProfile(next);
        if (!isCurrentProject(seq, expectedPath)) {
          return { ok: false, error: 'Project switched before save completed.' };
        }
        set({ profile: saved });
        return { ok: true };
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Failed to save project settings';
        if (isCurrentProject(seq, expectedPath)) {
          set({ profile: previousProfile, lastError: message });
        }
        return { ok: false, error: message };
      }
    },

    updateDefaults: (patch) => {
      const merged = sanitizeWorkbenchDefaults({ ...get().defaults, ...patch });
      saveWorkbenchDefaults(merged);
      set({ defaults: merged });
    },

    toggleProjectsRail: () => set((state) => ({ projectsRailOpen: !state.projectsRailOpen })),
    setProjectsRailOpen: (open) => set({ projectsRailOpen: open }),
    selectLeftNavTab: (tab) =>
      set((state) => {
        if (state.projectsRailOpen && state.leftNavTab === tab) {
          return { projectsRailOpen: false };
        }
        return { leftNavTab: tab, projectsRailOpen: true };
      }),
    setBuildView: (buildView) => set({ buildView }),
    openImportModal: (tab = 'local') => set({ importModalOpen: true, importModalInitialTab: tab }),
    closeImportModal: () => set({ importModalOpen: false }),

    refreshCheckpoints: async (workspacePath) => {
      const expectedPath = workspacePath ?? get().profile?.workspacePath;
      if (!expectedPath) return;
      const seq = loadProjectSeq;
      try {
        const checkpoints = await studio().workbenchListCheckpoints({ workspacePath: expectedPath });
        if (!isCurrentProject(seq, expectedPath)) return;
        set({ checkpoints });
      } catch {
        // Ignore transient refresh failure
      }
    },

    refreshDiff: async (workspacePath) => {
      const expectedPath = workspacePath ?? get().profile?.workspacePath;
      if (!expectedPath) return;
      const seq = loadProjectSeq;
      try {
        const diffReport = await studio().workbenchAnalyzeDiff({ workspacePath: expectedPath });
        if (!isCurrentProject(seq, expectedPath)) return;
        set({ diffReport });
      } catch {
        // Ignore transient refresh failure
      }
    },

    createCheckpoint: async (label) => {
      const expectedPath = get().profile?.workspacePath;
      if (!expectedPath) return false;
      const seq = loadProjectSeq;
      try {
        const result = await studio().workbenchCreateCheckpoint({ workspacePath: expectedPath, label });
        if (result.ok) {
          if (isCurrentProject(seq, expectedPath)) {
            await get().refreshCheckpoints(expectedPath);
          }
          return true;
        }
        if (isCurrentProject(seq, expectedPath)) {
          set({ lastError: result.error });
        }
        return false;
      } catch (error) {
        if (isCurrentProject(seq, expectedPath)) {
          set({ lastError: error instanceof Error ? error.message : 'Failed to create checkpoint' });
        }
        return false;
      }
    },

    revertCheckpoint: async (checkpointId, filePath) => {
      const expectedPath = get().profile?.workspacePath;
      if (!expectedPath) return { ok: false, error: 'No active project open' };
      const seq = loadProjectSeq;
      try {
        const result = await studio().workbenchRevertCheckpoint({
          workspacePath: expectedPath,
          checkpointId,
          ...(filePath ? { filePath } : {}),
        });
        if (result.ok) {
          if (isCurrentProject(seq, expectedPath)) {
            await get().refreshDiff(expectedPath);
          }
          return { ok: true };
        }
        if (isCurrentProject(seq, expectedPath)) {
          set({ lastError: result.error });
        }
        return { ok: false, error: result.error };
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Failed to revert checkpoint';
        if (isCurrentProject(seq, expectedPath)) {
          set({ lastError: message });
        }
        return { ok: false, error: message };
      }
    },

    runVerify: async (command) => {
      const expectedPath = get().profile?.workspacePath;
      if (!expectedPath) return null;
      const seq = loadProjectSeq;
      set({ isVerifying: true, lastError: null });
      try {
        const result = await studio().workbenchRunVerify({
          workspacePath: expectedPath,
          ...(command ? { command } : {}),
        });
        if (!isCurrentProject(seq, expectedPath)) return null;
        set({ verifyResult: result, isVerifying: false });
        return result;
      } catch (error) {
        if (!isCurrentProject(seq, expectedPath)) return null;
        set({
          isVerifying: false,
          lastError: error instanceof Error ? error.message : 'Verification command failed',
        });
        return null;
      }
    },

    clearError: () => set({ lastError: null }),
  };
});

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (event) => {
    if (event.key === WORKBENCH_DEFAULTS_STORAGE_KEY) {
      useWorkbenchStore.setState({ defaults: loadWorkbenchDefaults() });
    }
  });
}
