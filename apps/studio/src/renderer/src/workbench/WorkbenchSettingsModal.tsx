import { useEffect, useRef, useState } from 'react';
import type {
  BranchSwitchResult,
  DesignWritePolicy,
  GitBranchInfo,
  ProjectWorkbenchProfile,
  RepoInspectResult,
} from '@studio/events';
import { Dialog } from '../overlay/Dialog.js';
import { refreshProjects } from '../projects/store.js';
import { SettingsSurface } from '../settings/SettingsSurface.js';
import { useWorkspaceStore } from '../workspace/store.js';
import { studio } from '../bridge.js';
import { useWorkbenchStore, type WorkbenchSettingsTab } from './store.js';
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
  saveProfile: (patch: Partial<ProjectWorkbenchProfile>) => Promise<void>,
  patch: Partial<ProjectWorkbenchProfile>,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await saveProfile(patch);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Failed to save project settings' };
  }
}

export function WorkbenchSettingsModal(): React.JSX.Element {
  const activeTab = useWorkbenchStore((s) => s.settingsModalTab);
  const openSettingsModal = useWorkbenchStore((s) => s.openSettingsModal);
  const closeSettingsModal = useWorkbenchStore((s) => s.closeSettingsModal);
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

  const isOpen = activeTab !== null;
  const shownTab: WorkbenchSettingsTab = activeTab ?? 'ai';
  const workspacePath = workspace?.workspacePath;

  const shellRef = useRef<HTMLDivElement | null>(null);
  const wasOpenRef = useRef(false);
  const hydratedPathRef = useRef<string | undefined>(undefined);
  const hydratedFromProfileRef = useRef(false);

  useEffect(() => {
    const shell = shellRef.current;
    if (!isOpen || shell === null) return;
    shell.focus({ preventScroll: true });
    const stopNested = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      const sheet = event.target instanceof Element ? event.target.closest('dialog') : null;
      if (sheet !== null && shell.contains(sheet)) event.stopPropagation();
    };
    shell.addEventListener('keydown', stopNested);
    return () => {
      shell.removeEventListener('keydown', stopNested);
    };
  }, [isOpen]);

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

  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) closeSettingsModal();
      }}
      width="min(880px, 90vw)"
      maxHeight="86vh"
      padding={0}
      style={{ height: 620 }}
      aria-label="AI & Project Settings"
      data-testid="workbench-settings-modal"
    >
      {isOpen && (
        <div ref={shellRef} className="wb-modal-shell" tabIndex={-1}>
          <div className="wb-modal-head">
            <div style={{ fontSize: 14, fontWeight: 650 }}>AI & Project Settings</div>
            <button type="button" className="wb-btn-secondary" onClick={closeSettingsModal}>
              Close
            </button>
          </div>

          <div style={{ display: 'flex', flex: '1 1 auto', minHeight: 0, overflow: 'hidden' }}>
            <nav
              style={{
                width: 224,
                flexShrink: 0,
                borderRight: '1px solid var(--color-border, #e4e4e7)',
                padding: 10,
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
                background: 'var(--color-background-surface, #ffffff)',
              }}
            >
              <button
                type="button"
                className="wb-proj-btn"
                data-active={shownTab === 'ai' ? 'true' : undefined}
                onClick={() => openSettingsModal('ai')}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                  {shownTab === 'ai' ? (
                    <span className="wb-breathe-dot" aria-hidden="true" />
                  ) : (
                    <span style={{ width: 7, height: 7, flexShrink: 0 }} aria-hidden="true" />
                  )}
                  <span className="wb-proj-name">AI Engines, Models & MCP</span>
                </span>
              </button>
              {workspace && (
                <button
                  type="button"
                  className="wb-proj-btn"
                  data-active={shownTab === 'project' ? 'true' : undefined}
                  onClick={() => openSettingsModal('project')}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                    {shownTab === 'project' ? (
                      <span className="wb-breathe-dot" aria-hidden="true" />
                    ) : (
                      <span style={{ width: 7, height: 7, flexShrink: 0 }} aria-hidden="true" />
                    )}
                    <span className="wb-proj-name">Branch, Guard & Snapshots</span>
                  </span>
                </button>
              )}
            </nav>

            <div className="wb-modal-body" style={{ flex: '1 1 auto' }}>
              {shownTab === 'ai' ? (
                <SettingsSurface />
              ) : (
                <>
                  <div className="wb-card">
                    <div style={{ fontWeight: 600 }}>Bound Branch Management (switch main or any branch)</div>
                    <div className="wb-mono" style={{ fontSize: 11.5, color: 'var(--color-text-secondary)' }}>
                      {workspace?.workspacePath}
                    </div>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <select
                        className="wb-select wb-mono"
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
                              onClick={async () => {
                                const res = await revertCheckpoint(cp.id);
                                setStatusMessage(res.ok ? `Restored checkpoint ${cp.ref.slice(0, 8)}` : `Restore failed: ${res.error ?? ''}`);
                              }}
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
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </Dialog>
  );
}
