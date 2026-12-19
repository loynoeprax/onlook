import { create } from 'zustand';
import type {
  DiffGuardReport,
  ProjectWorkbenchProfile,
  TurnCheckpoint,
  VerifyRunResult,
  WorkbenchStage,
} from '@studio/events';
import { studio } from '../bridge.js';

export type WorkbenchSettingsTab = 'ai' | 'project';

interface WorkbenchStoreState {
  profile: ProjectWorkbenchProfile | null;
  projectsRailOpen: boolean;
  importModalOpen: boolean;
  settingsModalTab: WorkbenchSettingsTab | null;
  checkpoints: TurnCheckpoint[];
  diffReport: DiffGuardReport | null;
  verifyResult: VerifyRunResult | null;
  isVerifying: boolean;
  isLoading: boolean;
  lastError: string | null;

  loadForProject: (workspacePath: string) => Promise<void>;
  setStage: (stage: WorkbenchStage) => Promise<void>;
  saveProfile: (patch: Partial<ProjectWorkbenchProfile>) => Promise<void>;
  toggleProjectsRail: () => void;
  setProjectsRailOpen: (open: boolean) => void;
  openImportModal: () => void;
  closeImportModal: () => void;
  openSettingsModal: (tab?: WorkbenchSettingsTab) => void;
  closeSettingsModal: () => void;
  refreshCheckpoints: (workspacePath?: string) => Promise<void>;
  refreshDiff: (workspacePath?: string) => Promise<void>;
  createCheckpoint: (label: string) => Promise<boolean>;
  revertCheckpoint: (checkpointId: string, filePath?: string) => Promise<{ ok: boolean; error?: string }>;
  runVerify: (command?: string) => Promise<VerifyRunResult | null>;
  clearError: () => void;
}

export const useWorkbenchStore = create<WorkbenchStoreState>()((set, get) => ({
  profile: null,
  projectsRailOpen: true,
  importModalOpen: false,
  settingsModalTab: null,
  checkpoints: [],
  diffReport: null,
  verifyResult: null,
  isVerifying: false,
  isLoading: false,
  lastError: null,

  loadForProject: async (workspacePath) => {
    set({ isLoading: true, lastError: null });
    try {
      const [profile, checkpoints, diffReport] = await Promise.all([
        studio().workbenchGetProfile({ workspacePath }),
        studio().workbenchListCheckpoints({ workspacePath }),
        studio().workbenchAnalyzeDiff({ workspacePath }),
      ]);
      set({ profile, checkpoints, diffReport, isLoading: false, verifyResult: null });
    } catch (error) {
      set({
        isLoading: false,
        lastError: error instanceof Error ? error.message : 'Failed to load workbench profile',
      });
    }
  },

  setStage: async (stage) => {
    const current = get().profile;
    if (!current) return;
    const optimistic: ProjectWorkbenchProfile = { ...current, stage };
    set({ profile: optimistic });
    try {
      const saved = await studio().workbenchSaveProfile(optimistic);
      set({ profile: saved });
      if (stage === 'develop' || stage === 'test' || stage === 'release') {
        void get().refreshDiff(saved.workspacePath);
        void get().refreshCheckpoints(saved.workspacePath);
      }
    } catch (error) {
      set({ lastError: error instanceof Error ? error.message : 'Failed to save stage change' });
    }
  },

  saveProfile: async (patch) => {
    const current = get().profile;
    if (!current) return;
    const next: ProjectWorkbenchProfile = { ...current, ...patch };
    set({ profile: next });
    try {
      const saved = await studio().workbenchSaveProfile(next);
      set({ profile: saved });
    } catch (error) {
      set({ lastError: error instanceof Error ? error.message : 'Failed to save project settings' });
    }
  },

  toggleProjectsRail: () => set((state) => ({ projectsRailOpen: !state.projectsRailOpen })),
  setProjectsRailOpen: (open) => set({ projectsRailOpen: open }),
  openImportModal: () => set({ importModalOpen: true }),
  closeImportModal: () => set({ importModalOpen: false }),
  openSettingsModal: (tab = 'ai') => set({ settingsModalTab: tab }),
  closeSettingsModal: () => set({ settingsModalTab: null }),

  refreshCheckpoints: async (workspacePath) => {
    const target = workspacePath ?? get().profile?.workspacePath;
    if (!target) return;
    try {
      const checkpoints = await studio().workbenchListCheckpoints({ workspacePath: target });
      set({ checkpoints });
    } catch {
      // Ignore transient refresh failure
    }
  },

  refreshDiff: async (workspacePath) => {
    const target = workspacePath ?? get().profile?.workspacePath;
    if (!target) return;
    try {
      const diffReport = await studio().workbenchAnalyzeDiff({ workspacePath: target });
      set({ diffReport });
    } catch {
      // Ignore transient refresh failure
    }
  },

  createCheckpoint: async (label) => {
    const target = get().profile?.workspacePath;
    if (!target) return false;
    const result = await studio().workbenchCreateCheckpoint({ workspacePath: target, label });
    if (result.ok) {
      await get().refreshCheckpoints(target);
      return true;
    }
    set({ lastError: result.error });
    return false;
  },

  revertCheckpoint: async (checkpointId, filePath) => {
    const target = get().profile?.workspacePath;
    if (!target) return { ok: false, error: 'No active project open' };
    const result = await studio().workbenchRevertCheckpoint({
      workspacePath: target,
      checkpointId,
      ...(filePath ? { filePath } : {}),
    });
    if (result.ok) {
      await get().refreshDiff(target);
      return { ok: true };
    }
    set({ lastError: result.error });
    return { ok: false, error: result.error };
  },

  runVerify: async (command) => {
    const target = get().profile?.workspacePath;
    if (!target) return null;
    set({ isVerifying: true, lastError: null });
    try {
      const result = await studio().workbenchRunVerify({
        workspacePath: target,
        ...(command ? { command } : {}),
      });
      set({ verifyResult: result, isVerifying: false });
      return result;
    } catch (error) {
      set({
        isVerifying: false,
        lastError: error instanceof Error ? error.message : 'Verification command failed',
      });
      return null;
    }
  },

  clearError: () => set({ lastError: null }),
}));
