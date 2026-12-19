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
        setStatusMessage(`切换分支失败：${res.error}`);
      } else {
        setSelectedBranch(res.branch);
        setNewBranchName('');
        setStatusMessage(`已切换到分支 ${res.branch}`);
        const refreshed = await studio().workbenchInspectRepo({ pathOrUrl: workspace.workspacePath });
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
      setStatusMessage('项目配置与代码保护策略已保存生效。');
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
      aria-label="AI 工具与项目配置中心"
      data-testid="workbench-settings-modal"
    >
      <div className="wb-modal-shell">
        <div className="wb-modal-head">
          <div style={{ fontSize: 14, fontWeight: 650 }}>AI 工具与项目配置中心</div>
          <button type="button" className="wb-btn-secondary" onClick={closeSettingsModal}>
            关闭
          </button>
        </div>

        <div style={{ display: 'flex', flex: '1 1 auto', minHeight: 0, overflow: 'hidden' }}>
          <nav
            style={{
              width: 184,
              flexShrink: 0,
              borderRight: '1px solid var(--color-border, #e4e4e7)',
              padding: 10,
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
              background: 'var(--studio-ground, #f9fafb)',
            }}
          >
            <button
              type="button"
              className="wb-proj-btn"
              data-active={shownTab === 'ai' ? 'true' : undefined}
              onClick={() => openSettingsModal('ai')}
            >
              <span className="wb-proj-name">AI 引擎、模型与 MCP</span>
            </button>
            {workspace && (
              <button
                type="button"
                className="wb-proj-btn"
                data-active={shownTab === 'project' ? 'true' : undefined}
                onClick={() => openSettingsModal('project')}
              >
                <span className="wb-proj-name">当前项目、分支与快照</span>
              </button>
            )}
          </nav>

          <div className="wb-modal-body" style={{ flex: '1 1 auto' }}>
            {shownTab === 'ai' ? (
              <SettingsSurface />
            ) : (
              <>
                <div className="wb-card">
                  <div style={{ fontWeight: 600 }}>绑定分支管理（可自由切换 main 或其他分支）</div>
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
                      切换分支
                    </button>
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <input
                      className="wb-input wb-mono"
                      placeholder="或输入新分支名直接创建并切换…"
                      value={newBranchName}
                      onChange={(e) => setNewBranchName(e.target.value)}
                    />
                    <button
                      type="button"
                      className="wb-btn-secondary"
                      disabled={busy || !newBranchName.trim()}
                      onClick={() => void handleSwitchBranch(newBranchName, true)}
                    >
                      新建并切换
                    </button>
                  </div>
                </div>

                <div className="wb-card">
                  <div style={{ fontWeight: 600 }}>代码防误删保护与运行命令</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <label style={{ fontWeight: 500 }}>设计阶段写入策略</label>
                    <select
                      className="wb-select"
                      value={policy}
                      onChange={(e) => setPolicy(e.target.value as DesignWritePolicy)}
                    >
                      <option value="sandbox">沙箱原型隔离（默认：设计探索写隔离目录，不覆盖原有前端页面）</option>
                      <option value="targeted">局部精修（只改选中组件，保留业务接口与路由）</option>
                      <option value="free">自由改写（适合全新空白项目）</option>
                    </select>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <label style={{ fontWeight: 500 }}>设计系统规范路径（DESIGN.md）</label>
                    <input
                      className="wb-input wb-mono"
                      value={designSpecPath}
                      onChange={(e) => setDesignSpecPath(e.target.value)}
                    />
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <label style={{ fontWeight: 500 }}>Dev Server 启动命令</label>
                      <input
                        className="wb-input wb-mono"
                        value={devCommand}
                        onChange={(e) => setDevCommand(e.target.value)}
                      />
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <label style={{ fontWeight: 500 }}>测试校验命令</label>
                      <input
                        className="wb-input wb-mono"
                        value={verifyCommand}
                        onChange={(e) => setVerifyCommand(e.target.value)}
                      />
                    </div>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <label style={{ fontWeight: 500 }}>发布部署命令（可选）</label>
                    <input
                      className="wb-input wb-mono"
                      value={deployCommand}
                      onChange={(e) => setDeployCommand(e.target.value)}
                      placeholder="例如增量构建与健康检查脚本"
                    />
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      className="wb-btn-primary"
                      disabled={busy}
                      onClick={() => void handleSaveProjectConfig()}
                    >
                      保存项目配置
                    </button>
                  </div>
                </div>

                <div className="wb-card">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <span style={{ fontWeight: 600 }}>对话前自动快照（一键撤销防误删）</span>
                    <button
                      type="button"
                      className="wb-btn-secondary"
                      onClick={() => void createCheckpoint('手动保存安全快照')}
                    >
                      立即打快照
                    </button>
                  </div>
                  {checkpoints.length === 0 ? (
                    <div style={{ color: 'var(--color-text-secondary)' }}>
                      每次在 Project Chat 发出指令前会自动创建不污染 Git 历史的快照，随时可一键还原。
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
                              setStatusMessage(res.ok ? `已还原到快照 ${cp.ref.slice(0, 8)}` : `还原失败：${res.error ?? ''}`);
                            }}
                          >
                            还原到此快照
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
