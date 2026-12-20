import { useEffect, useRef, useState } from 'react';
import type {
  BranchSwitchResult,
  DesignWritePolicy,
  GitBranchInfo,
  ProjectWorkbenchProfile,
  RepoInspectResult,
} from '@studio/events';
import { refreshProjects } from '../projects/store.js';
import { useSettingsDialogStore } from '../settings/settingsDialogStore.js';
import { useWorkspaceStore } from '../workspace/store.js';
import { studio } from '../bridge.js';
import { useWorkbenchStore } from './store.js';
import './workbench.css';

async function safeInspectRepoBranches(pathOrUrl: string): Promise<RepoInspectResult> {
  try {
    return await studio().workbenchInspectRepo({ pathOrUrl });
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Failed to inspect repository' };
  }
}

async function safeSwitchRepoBranch(
  workspacePath: string,
  branch: string,
  createIfMissing: boolean,
): Promise<BranchSwitchResult> {
  try {
    return await studio().workbenchSwitchBranch({ workspacePath, branch, createIfMissing });
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Failed to switch branch' };
  }
}

async function safeSaveProjectSettings(
  saveProfile: (patch: Partial<ProjectWorkbenchProfile>) => Promise<{ ok: true } | { ok: false; error: string }>,
  patch: Partial<ProjectWorkbenchProfile>,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    return await saveProfile(patch);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Failed to save project settings' };
  }
}

async function safeRevertProjectCheckpoint(
  revertCheckpoint: (checkpointId: string) => Promise<{ ok: boolean; error?: string }>,
  checkpointId: string,
): Promise<{ ok: boolean; error?: string }> {
  try {
    return await revertCheckpoint(checkpointId);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Restore failed' };
  }
}

async function safePickDefaultWorkspaceDir(): Promise<
  | { ok: true; canceled: boolean; folderPath?: string }
  | { ok: false; error: string }
> {
  try {
    const picked = await studio().pickFolder({
      title: 'Select Default Workspace Directory',
      buttonLabel: 'Select Folder',
    });
    const folderPath = picked.folder?.path;
    return {
      ok: true,
      canceled: Boolean(picked.canceled),
      ...(folderPath ? { folderPath } : {}),
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Failed to open folder picker' };
  }
}

export function WorkbenchGlobalDefaults(): React.JSX.Element {
  const defaults = useWorkbenchStore((s) => s.defaults);
  const updateDefaults = useWorkbenchStore((s) => s.updateDefaults);
  const [dirInput, setDirInput] = useState(defaults.workspaceRootDir);
  const [savedNotice, setSavedNotice] = useState(false);
  const [dirError, setDirError] = useState<string | null>(null);
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setDirInput(defaults.workspaceRootDir);
  }, [defaults.workspaceRootDir]);

  useEffect(
    () => () => {
      if (savedTimerRef.current !== null) {
        clearTimeout(savedTimerRef.current);
        savedTimerRef.current = null;
      }
    },
    [],
  );

  const flashSaved = (): void => {
    setSavedNotice(true);
    if (savedTimerRef.current !== null) clearTimeout(savedTimerRef.current);
    savedTimerRef.current = setTimeout(() => {
      savedTimerRef.current = null;
      setSavedNotice(false);
    }, 1500);
  };

  const applyPatch = (patch: Partial<typeof defaults>): void => {
    setDirError(null);
    updateDefaults(patch);
    flashSaved();
  };

  const commitWorkspaceDir = (): void => {
    const trimmed = dirInput.trim() || '~/Projects';
    if (trimmed !== defaults.workspaceRootDir) {
      applyPatch({ workspaceRootDir: trimmed });
    } else if (dirInput !== trimmed) {
      setDirInput(trimmed);
    }
  };

  const handleBrowseRootDir = async (): Promise<void> => {
    setDirError(null);
    const picked = await safePickDefaultWorkspaceDir();
    if (!picked.ok) {
      setDirError(picked.error);
      return;
    }
    if (picked.canceled || !picked.folderPath) return;
    setDirInput(picked.folderPath);
    applyPatch({ workspaceRootDir: picked.folderPath });
  };

  return (
    <section
      data-testid="workbench-global-defaults"
      style={{
        width: '100%',
        maxWidth: 600,
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <div
          style={{
            fontSize: 12,
            fontWeight: 600,
            color: 'var(--panel-ink-2, var(--color-text-secondary))',
          }}
        >
          Workspace Defaults
        </div>
        {savedNotice && (
          <span className="wb-badge wb-badge-ok" style={{ padding: '1px 7px', fontSize: 10.5 }}>
            Saved
          </span>
        )}
      </div>

      <div className="wb-card" style={{ gap: 14, padding: 14 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <label htmlFor="wb-default-workspace-dir" style={{ fontWeight: 600 }}>
            Workspace Root Directory
          </label>
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              id="wb-default-workspace-dir"
              data-testid="wb-default-workspace-dir"
              className="wb-input wb-mono"
              value={dirInput}
              placeholder="~/Projects"
              onChange={(e) => setDirInput(e.target.value)}
              onBlur={commitWorkspaceDir}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.currentTarget.blur();
                }
              }}
            />
            <button
              type="button"
              className="wb-btn-secondary"
              onClick={() => void handleBrowseRootDir()}
            >
              Browse
            </button>
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--color-text-secondary)', lineHeight: 1.45 }}>
            Used by New GitHub Repo, Git Clone, /new-repo, and auto-created workspaces.
          </div>
          {dirError && (
            <div style={{ fontSize: 11.5, color: '#be123c' }}>{dirError}</div>
          )}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <label htmlFor="wb-default-visibility" style={{ fontWeight: 600 }}>
              Default Repository Visibility
            </label>
            <select
              id="wb-default-visibility"
              className="wb-select"
              value={defaults.defaultVisibility}
              onChange={(e) => applyPatch({ defaultVisibility: e.target.value as 'public' | 'private' })}
            >
              <option value="public">Public</option>
              <option value="private">Private</option>
            </select>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <label htmlFor="wb-default-scaffold" style={{ fontWeight: 600 }}>
              Default Starter Template
            </label>
            <select
              id="wb-default-scaffold"
              className="wb-select"
              value={defaults.defaultScaffold}
              onChange={(e) => applyPatch({ defaultScaffold: e.target.value as 'web-starter' | 'empty' })}
            >
              <option value="web-starter">Interactive Web Starter</option>
              <option value="empty">Empty Repository</option>
            </select>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <label htmlFor="wb-default-mode" style={{ fontWeight: 600 }}>
              Default Workspace Mode
            </label>
            <select
              id="wb-default-mode"
              className="wb-select"
              value={defaults.defaultWorkspaceMode}
              onChange={(e) => applyPatch({ defaultWorkspaceMode: e.target.value as 'in-place' | 'worktree' })}
            >
              <option value="in-place">In-Place Branch</option>
              <option value="worktree">Isolated Worktree</option>
            </select>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <label htmlFor="wb-default-policy" style={{ fontWeight: 600 }}>
              Default Code Protection
            </label>
            <select
              id="wb-default-policy"
              className="wb-select"
              value={defaults.defaultWritePolicy}
              onChange={(e) => applyPatch({ defaultWritePolicy: e.target.value as DesignWritePolicy })}
            >
              <option value="sandbox">Sandbox Isolation</option>
              <option value="targeted">Targeted Edits</option>
              <option value="free">Free Rewrite</option>
            </select>
          </div>
        </div>
      </div>
    </section>
  );
}

export function WorkbenchProjectSettings(): React.JSX.Element {
  const isOpen = useSettingsDialogStore((s) => s.isOpen && s.area === 'project');
  const profile = useWorkbenchStore((s) => s.profile);
  const saveProfile = useWorkbenchStore((s) => s.saveProfile);
  const checkpoints = useWorkbenchStore((s) => s.checkpoints);
  const createCheckpoint = useWorkbenchStore((s) => s.createCheckpoint);
  const revertCheckpoint = useWorkbenchStore((s) => s.revertCheckpoint);
  const refreshDiff = useWorkbenchStore((s) => s.refreshDiff);
  const workspace = useWorkspaceStore((s) => s.workspace);

  const [branchInfo, setBranchInfo] = useState<GitBranchInfo | null>(null);
  const [selectedBranch, setSelectedBranch] = useState('');
  const [newBranchName, setNewBranchName] = useState('');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [designSpecPath, setDesignSpecPath] = useState('');
  const [devCommand, setDevCommand] = useState('');
  const [verifyCommand, setVerifyCommand] = useState('');
  const [deployCommand, setDeployCommand] = useState('');
  const [policy, setPolicy] = useState<DesignWritePolicy>('sandbox');

  const workspacePath = workspace?.workspacePath;
  const wasOpenRef = useRef(false);
  const hydratedPathRef = useRef<string | undefined>(undefined);
  const hydratedFromProfileRef = useRef(false);

  useEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false;
      hydratedPathRef.current = undefined;
      hydratedFromProfileRef.current = false;
      return;
    }

    const justOpenedOrSwitchedProject =
      !wasOpenRef.current || hydratedPathRef.current !== workspacePath;
    const matchingProfile =
      profile && workspacePath && profile.workspacePath === workspacePath ? profile : null;

    if (justOpenedOrSwitchedProject) {
      wasOpenRef.current = true;
      hydratedPathRef.current = workspacePath;
      hydratedFromProfileRef.current = matchingProfile !== null;
      setStatusMessage(null);
      setBranchInfo(null);
      setSelectedBranch(workspace?.branchName ?? '');
      setNewBranchName('');
      if (matchingProfile) {
        setDesignSpecPath(matchingProfile.designSpecPath);
        setDevCommand(matchingProfile.devCommand);
        setVerifyCommand(matchingProfile.verifyCommand);
        setDeployCommand(matchingProfile.deployCommand);
        setPolicy(matchingProfile.designWritePolicy);
      } else {
        setDesignSpecPath('');
        setDevCommand('');
        setVerifyCommand('');
        setDeployCommand('');
        setPolicy('sandbox');
      }
      if (!workspacePath) return;
      let active = true;
      const targetPath = workspacePath;
      void safeInspectRepoBranches(targetPath).then((res) => {
        if (active && res.ok) {
          setBranchInfo(res.branches);
          setSelectedBranch(res.branches.current);
        }
      });
      return () => {
        active = false;
      };
    }

    if (!hydratedFromProfileRef.current && matchingProfile) {
      hydratedFromProfileRef.current = true;
      setDesignSpecPath(matchingProfile.designSpecPath);
      setDevCommand(matchingProfile.devCommand);
      setVerifyCommand(matchingProfile.verifyCommand);
      setDeployCommand(matchingProfile.deployCommand);
      setPolicy(matchingProfile.designWritePolicy);
    }
    return undefined;
  }, [isOpen, workspacePath, workspace?.branchName, profile]);

  const handleSwitchBranch = async (branch: string, createIfMissing = false): Promise<void> => {
    if (!workspacePath || !branch.trim()) return;
    const targetPath = workspacePath;
    setBusy(true);
    setStatusMessage(null);
    const res = await safeSwitchRepoBranch(targetPath, branch.trim(), createIfMissing);
    if (hydratedPathRef.current !== targetPath) {
      setBusy(false);
      return;
    }
    if (!res.ok) {
      setBusy(false);
      setStatusMessage(`Failed to switch branch: ${res.error}`);
      return;
    }
    setSelectedBranch(res.branch);
    setNewBranchName('');
    setStatusMessage(`Switched to branch ${res.branch}`);
    const curWs = useWorkspaceStore.getState().workspace;
    if (curWs && curWs.workspacePath === targetPath) {
      useWorkspaceStore.getState().setWorkspace({ ...curWs, branchName: res.branch });
    }
    const [refreshed] = await Promise.all([
      safeInspectRepoBranches(targetPath),
      refreshDiff(targetPath),
      refreshProjects(),
    ]);
    setBusy(false);
    if (hydratedPathRef.current === targetPath && refreshed.ok) {
      setBranchInfo(refreshed.branches);
    }
  };

  const handleSaveProjectConfig = async (): Promise<void> => {
    setBusy(true);
    const res = await safeSaveProjectSettings(saveProfile, {
      designSpecPath: designSpecPath.trim(),
      devCommand: devCommand.trim(),
      verifyCommand: verifyCommand.trim(),
      deployCommand: deployCommand.trim(),
      designWritePolicy: policy,
    });
    setBusy(false);
    if (res.ok) {
      setStatusMessage('Project configuration and code-protection policy saved.');
    } else {
      setStatusMessage(`Failed to save settings: ${res.error}`);
    }
  };

  const handleRestoreCheckpoint = async (cpId: string, cpRef: string): Promise<void> => {
    const res = await safeRevertProjectCheckpoint(revertCheckpoint, cpId);
    setStatusMessage(
      res.ok ? `Restored checkpoint ${cpRef.slice(0, 8)}` : `Restore failed: ${res.error ?? ''}`,
    );
  };

  return (
    <div data-testid="workbench-project-settings" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="wb-card">
        <div style={{ fontWeight: 600 }}>Bound Branch Management (switch main or any branch)</div>
        <div
          className="wb-mono"
          title={workspace?.workspacePath}
          style={{ fontSize: 11.5, color: 'var(--color-text-secondary)' }}
        >
          {workspace?.workspacePath?.includes('/workspaces/blank-')
            ? `Blank Sandbox · ${workspace.workspaceName}`
            : workspace?.workspacePath}
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <select
            className="wb-select wb-mono"
            aria-label="Bound git branch"
            style={{ flex: 1 }}
            value={selectedBranch}
            onChange={(e) => setSelectedBranch(e.target.value)}
          >
            {(branchInfo?.local ?? ['main']).map((branch) => (
              <option key={branch} value={branch}>
                {branch}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="wb-btn-primary"
            disabled={busy || !selectedBranch || selectedBranch === branchInfo?.current}
            onClick={() => void handleSwitchBranch(selectedBranch, false)}
          >
            Switch Branch
          </button>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input
            className="wb-input wb-mono"
            aria-label="New branch name"
            placeholder="Or enter a new branch name to create & switch…"
            value={newBranchName}
            onChange={(e) => setNewBranchName(e.target.value)}
          />
          <button
            type="button"
            className="wb-btn-secondary"
            disabled={busy || !newBranchName.trim()}
            onClick={() => void handleSwitchBranch(newBranchName, true)}
          >
            Create & Switch
          </button>
        </div>
      </div>

      <div className="wb-card">
        <div style={{ fontWeight: 600 }}>Code Protection Policy & Commands</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <label htmlFor="wb-set-policy" style={{ fontWeight: 500 }}>Design-Stage Write Policy</label>
          <select
            id="wb-set-policy"
            className="wb-select"
            value={policy}
            onChange={(e) => setPolicy(e.target.value as DesignWritePolicy)}
          >
            <option value="sandbox">Sandbox Preview Isolation (Default: isolate design explorations)</option>
            <option value="targeted">Targeted Edits (modify selected components, preserve routes/API)</option>
            <option value="free">Free Rewrite (suitable for new blank prototypes)</option>
          </select>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <label htmlFor="wb-set-design-spec" style={{ fontWeight: 500 }}>Design System Spec Path (DESIGN.md)</label>
          <input
            id="wb-set-design-spec"
            className="wb-input wb-mono"
            value={designSpecPath}
            onChange={(e) => setDesignSpecPath(e.target.value)}
          />
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <label htmlFor="wb-set-dev-cmd" style={{ fontWeight: 500 }}>Dev Server Command</label>
            <input
              id="wb-set-dev-cmd"
              className="wb-input wb-mono"
              value={devCommand}
              onChange={(e) => setDevCommand(e.target.value)}
              placeholder="e.g. node server.mjs (auto-detected)"
            />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <label htmlFor="wb-set-verify-cmd" style={{ fontWeight: 500 }}>Verification Command</label>
            <input
              id="wb-set-verify-cmd"
              className="wb-input wb-mono"
              value={verifyCommand}
              onChange={(e) => setVerifyCommand(e.target.value)}
            />
          </div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <label htmlFor="wb-set-deploy-cmd" style={{ fontWeight: 500 }}>Deploy Command (Optional)</label>
          <input
            id="wb-set-deploy-cmd"
            className="wb-input wb-mono"
            value={deployCommand}
            onChange={(e) => setDeployCommand(e.target.value)}
            placeholder="e.g. incremental build & health-check script"
          />
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="wb-btn-primary"
            disabled={busy}
            onClick={() => void handleSaveProjectConfig()}
          >
            Save Settings
          </button>
        </div>
      </div>

      <div className="wb-card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontWeight: 600 }}>Pre-Turn Checkpoints (1-Click Undo)</span>
          <button
            type="button"
            className="wb-btn-secondary"
            onClick={() => void createCheckpoint('Manual safety checkpoint')}
          >
            Create Snapshot
          </button>
        </div>
        {checkpoints.length === 0 ? (
          <div style={{ color: 'var(--color-text-secondary)' }}>
            Before every AI prompt in Project Chat, a silent snapshot is recorded without polluting Git history so you can undo anytime.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {checkpoints.slice(0, 6).map((cp) => (
              <div
                key={cp.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  padding: '6px 8px',
                  borderRadius: 7,
                  border: '1px solid var(--color-border, #e4e4e7)',
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {cp.label}
                  </div>
                  <div className="wb-mono" style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>
                    {cp.ref.slice(0, 8)} · {new Date(cp.createdAt).toLocaleTimeString()}
                  </div>
                </div>
                <button
                  type="button"
                  className="wb-btn-danger"
                  onClick={() => void handleRestoreCheckpoint(cp.id, cp.ref)}
                >
                  Restore
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {statusMessage && (
        <div className="wb-badge wb-badge-info" style={{ padding: '7px 10px', whiteSpace: 'normal' }}>
          {statusMessage}
        </div>
      )}
    </div>
  );
}
