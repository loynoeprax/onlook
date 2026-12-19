import { useEffect, useState } from 'react';
import type { DesignWritePolicy, GitBranchInfo } from '@studio/events';
import { Dialog } from '../overlay/Dialog.js';
import { SettingsSurface } from '../settings/SettingsSurface.js';
import { useWorkspaceStore } from '../workspace/store.js';
import { studio } from '../bridge.js';
import { useWorkbenchStore, type WorkbenchSettingsTab } from './store.js';
import './workbench.css';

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

  useEffect(() => {
    if (!activeTab || !workspace) return;
    setStatusMessage(null);
    if (profile) {
      setDesignSpecPath(profile.designSpecPath);
      setDevCommand(profile.devCommand);
      setVerifyCommand(profile.verifyCommand);
      setDeployCommand(profile.deployCommand);
      setPolicy(profile.designWritePolicy);
    }
    void studio()
      .workbenchInspectRepo({ pathOrUrl: workspace.workspacePath })
      .then((res) => {
        if (res.ok) {
          setBranchInfo(res.branches);
          setSelectedBranch(res.branches.current);
        }
      })
      .catch(() => {});
  }, [activeTab, workspace, profile]);

  const handleSwitchBranch = async (branch: string, createIfMissing = false): Promise<void> => {
    if (!workspace || !branch.trim()) return;
    setBusy(true);
    setStatusMessage(null);
    try {
      const res = await studio().workbenchSwitchBranch({
        workspacePath: workspace.workspacePath,
        branch: branch.trim(),
        createIfMissing,
      });
      if (!res.ok) {
        setStatusMessage(`Failed to switch branch: ${res.error}`);
      } else {
        setSelectedBranch(res.branch);
        setNewBranchName('');
        setStatusMessage(`Switched to branch ${res.branch}`);
        const [refreshed] = await Promise.all([
          studio().workbenchInspectRepo({ pathOrUrl: workspace.workspacePath }),
          refreshDiff(workspace.workspacePath),
        ]);
        if (refreshed.ok) setBranchInfo(refreshed.branches);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSaveProjectConfig = async (): Promise<void> => {
    setBusy(true);
    try {
      await saveProfile({
        designSpecPath: designSpecPath.trim(),
        devCommand: devCommand.trim(),
        verifyCommand: verifyCommand.trim(),
        deployCommand: deployCommand.trim(),
        designWritePolicy: policy,
      });
      setStatusMessage('Project configuration and code-protection policy saved.');
    } finally {
      setBusy(false);
    }
  };

  const isOpen = activeTab !== null;
  const shownTab: WorkbenchSettingsTab = activeTab ?? 'ai';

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
      <div className="wb-modal-shell">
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
    </Dialog>
  );
}
