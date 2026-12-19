import { useState } from 'react';
import type { DesignWritePolicy, RepoInspectResultOk, WorkspaceCreated } from '@studio/events';
import { Dialog } from '../overlay/Dialog.js';
import { studio } from '../bridge.js';
import { startBlankCreate } from '../create/store.js';
import { openCreated } from '../workspace/session.js';
import { refreshProjects } from '../projects/store.js';
import { useWorkbenchStore } from './store.js';
import './workbench.css';

type ImportSourceTab = 'local' | 'git-url' | 'blank';

export function RepoImportModal({
  onImported,
}: {
  onImported?: (workspace: WorkspaceCreated) => void;
}): React.JSX.Element {
  const isOpen = useWorkbenchStore((s) => s.importModalOpen);
  const closeImportModal = useWorkbenchStore((s) => s.closeImportModal);

  const [tab, setTab] = useState<ImportSourceTab>('local');
  const [pathOrUrl, setPathOrUrl] = useState('/home/desktop/platform');
  const [cloneDir, setCloneDir] = useState('/home/desktop/Projects');
  const [inspecting, setInspecting] = useState(false);
  const [inspected, setInspected] = useState<RepoInspectResultOk | null>(null);
  const [inspectError, setInspectError] = useState<string | null>(null);

  const [branch, setBranch] = useState('main');
  const [mode, setMode] = useState<'in-place' | 'worktree'>('in-place');
  const [displayName, setDisplayName] = useState('');
  const [devCommand, setDevCommand] = useState('');
  const [verifyCommand, setVerifyCommand] = useState('pnpm tsc --noEmit');
  const [designSpecPath, setDesignSpecPath] = useState('/home/desktop/platform/.stitch/DESIGN.md');
  const [policy, setPolicy] = useState<DesignWritePolicy>('sandbox');
  const [importing, setImporting] = useState(false);

  const handleInspect = async (target?: string): Promise<void> => {
    const query = (target ?? pathOrUrl).trim();
    if (!query) return;
    setInspecting(true);
    setInspectError(null);
    try {
      const res = await studio().workbenchInspectRepo({ pathOrUrl: query });
      if (!res.ok) {
        setInspected(null);
        setInspectError(res.error);
      } else {
        setInspected(res);
        setBranch(res.branches.current || 'main');
        setDisplayName(res.repoName);
        if (res.suggestedDevCommand) setDevCommand(res.suggestedDevCommand);
        if (res.suggestedVerifyCommand) setVerifyCommand(res.suggestedVerifyCommand);
        if (res.detectedDesignSpec) setDesignSpecPath(res.detectedDesignSpec);
        setPolicy(res.isGitRepo ? 'sandbox' : 'free');
      }
    } catch (error) {
      setInspectError(error instanceof Error ? error.message : '探测仓库失败');
    } finally {
      setInspecting(false);
    }
  };

  const handleBrowseFolder = async (): Promise<void> => {
    const picked = await studio().pickFolder({
      title: '选择本地代码仓库',
      buttonLabel: '选择目录',
    });
    const folderPath = picked.folder?.path;
    if (picked.canceled || !folderPath) return;
    setPathOrUrl(folderPath);
    await handleInspect(folderPath);
  };

  const handleConfirmImport = async (): Promise<void> => {
    if (tab === 'blank') {
      closeImportModal();
      startBlankCreate('projects', (workspace: WorkspaceCreated) => {
        void openCreated(workspace).then((opened) => {
          if (opened.kind === 'ready') onImported?.(opened.workspace);
        });
      });
      return;
    }

    setImporting(true);
    setInspectError(null);
    try {
      const res = await studio().workbenchImportRepo({
        source: tab === 'git-url' ? 'git-url' : 'local',
        pathOrUrl,
        ...(tab === 'git-url' ? { cloneDir } : {}),
        branch,
        mode,
        ...(displayName.trim() ? { displayName: displayName.trim() } : {}),
        ...(devCommand.trim() ? { devCommand: devCommand.trim() } : {}),
        ...(verifyCommand.trim() ? { verifyCommand: verifyCommand.trim() } : {}),
        ...(designSpecPath.trim() ? { designSpecPath: designSpecPath.trim() } : {}),
        designWritePolicy: policy,
      });
      if (!res.ok) {
        setInspectError(res.error);
        return;
      }
      await refreshProjects();
      closeImportModal();
      const opened = await openCreated(res.workspace);
      if (opened.kind === 'ready') onImported?.(opened.workspace);
    } catch (error) {
      setInspectError(error instanceof Error ? error.message : '导入仓库失败');
    } finally {
      setImporting(false);
    }
  };

  const branchOptions = inspected
    ? Array.from(new Set([inspected.branches.current, ...inspected.branches.local, 'main'].filter(Boolean)))
    : ['main'];

  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) closeImportModal();
      }}
      purpose="form"
      width="min(660px, 90vw)"
      maxHeight="84vh"
      padding={0}
      style={{ height: 590 }}
      aria-label="导入代码仓库与新建项目"
      data-testid="workbench-import-modal"
    >
      <div className="wb-modal-shell">
        <div className="wb-modal-head">
          <div>
            <div style={{ fontSize: 14, fontWeight: 650 }}>导入代码仓库 / 新建项目</div>
            <div style={{ fontSize: 11.5, color: 'var(--color-text-secondary)', marginTop: 2 }}>
              支持本地目录挂载、Git 远程克隆与分支绑定，自动配置防误删保护与设计规范。
            </div>
          </div>
          <button type="button" className="wb-btn-secondary" onClick={closeImportModal}>
            关闭
          </button>
        </div>

        {/* Tab Strip */}
        <div
          style={{
            display: 'flex',
            gap: 16,
            padding: '8px 18px 0',
            borderBottom: '1px solid var(--color-border, #e4e4e7)',
            flexShrink: 0,
          }}
        >
          {(
            [
              ['local', '本地代码仓库'],
              ['git-url', 'GitHub / Git 远程克隆'],
              ['blank', '空白可交互 Demo'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => {
                setTab(key);
                setInspectError(null);
              }}
              style={{
                appearance: 'none',
                border: 0,
                borderBottom: tab === key ? '2px solid var(--color-text-primary, #18181b)' : '2px solid transparent',
                background: 'transparent',
                color: tab === key ? 'var(--color-text-primary, #18181b)' : 'var(--color-text-secondary, #52525b)',
                fontWeight: tab === key ? 600 : 500,
                fontSize: 12,
                padding: '6px 2px 9px',
                cursor: 'pointer',
              }}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="wb-modal-body">
          {tab === 'blank' ? (
            <div className="wb-card">
              <div style={{ fontWeight: 600 }}>创建空白可交互画布 Demo</div>
              <div style={{ color: 'var(--color-text-secondary)', lineHeight: 1.55 }}>
                立即初始化独立的 React + Vite 可交互沙箱项目，启动本地 Dev Server 并在 Onlook 画布中直接设计与体验，不触碰任何现有业务仓库。
              </div>
            </div>
          ) : (
            <>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label style={{ fontWeight: 600 }}>
                  {tab === 'local' ? '本地仓库目录' : 'Git / GitHub 仓库地址'}
                </label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    className="wb-input wb-mono"
                    value={pathOrUrl}
                    onChange={(e) => setPathOrUrl(e.target.value)}
                    placeholder={tab === 'local' ? '/home/desktop/platform/plugins/paperclip-pim' : 'https://github.com/loynoeprax/onlook.git'}
                  />
                  {tab === 'local' && (
                    <button type="button" className="wb-btn-secondary" onClick={() => void handleBrowseFolder()}>
                      浏览
                    </button>
                  )}
                  <button
                    type="button"
                    className="wb-btn-secondary"
                    disabled={inspecting}
                    onClick={() => void handleInspect()}
                  >
                    {inspecting ? '探测中…' : '探测分支'}
                  </button>
                </div>
                {inspected && (
                  <div style={{ fontSize: 11.5, color: '#047857' }}>
                    已识别仓库：{inspected.repoName}（当前分支 {inspected.branches.current}，本地共 {inspected.branches.local.length} 个分支）
                  </div>
                )}
              </div>

              {tab === 'git-url' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <label style={{ fontWeight: 600 }}>克隆落盘父目录</label>
                  <input
                    className="wb-input wb-mono"
                    value={cloneDir}
                    onChange={(e) => setCloneDir(e.target.value)}
                  />
                </div>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <label style={{ fontWeight: 600 }}>绑定分支</label>
                  <select className="wb-select wb-mono" value={branch} onChange={(e) => setBranch(e.target.value)}>
                    {branchOptions.map((item) => (
                      <option key={item} value={item}>
                        {item}
                      </option>
                    ))}
                  </select>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <label style={{ fontWeight: 600 }}>工作区写入模式</label>
                  <select
                    className="wb-select"
                    value={mode}
                    onChange={(e) => setMode(e.target.value as 'in-place' | 'worktree')}
                  >
                    <option value="in-place">原地直连分支（可直接切换 main / 其他分支）</option>
                    <option value="worktree">隔离 Worktree 沙箱（独立副本）</option>
                  </select>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <label style={{ fontWeight: 600 }}>代码防误删保护策略</label>
                  <select
                    className="wb-select"
                    value={policy}
                    onChange={(e) => setPolicy(e.target.value as DesignWritePolicy)}
                  >
                    <option value="sandbox">沙箱原型隔离（推荐：设计态不覆写既有业务页）</option>
                    <option value="targeted">局部精修（仅改选中组件，保留其余逻辑）</option>
                    <option value="free">自由改写（适合全新空白项目）</option>
                  </select>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <label style={{ fontWeight: 600 }}>项目显示名称</label>
                  <input
                    className="wb-input"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="留空则默认使用目录名"
                  />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <label style={{ fontWeight: 600 }}>Dev Server 启动命令</label>
                  <input
                    className="wb-input wb-mono"
                    value={devCommand}
                    onChange={(e) => setDevCommand(e.target.value)}
                    placeholder="pnpm dev"
                  />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <label style={{ fontWeight: 600 }}>自动校验命令（测试阶段）</label>
                  <input
                    className="wb-input wb-mono"
                    value={verifyCommand}
                    onChange={(e) => setVerifyCommand(e.target.value)}
                    placeholder="pnpm tsc --noEmit"
                  />
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <label style={{ fontWeight: 600 }}>绑定设计系统规范（自动注入 AI 对话）</label>
                <input
                  className="wb-input wb-mono"
                  value={designSpecPath}
                  onChange={(e) => setDesignSpecPath(e.target.value)}
                  placeholder="/home/desktop/platform/.stitch/DESIGN.md"
                />
              </div>
            </>
          )}

          {inspectError && (
            <div className="wb-badge wb-badge-danger" style={{ padding: '8px 10px', whiteSpace: 'normal' }}>
              {inspectError}
            </div>
          )}
        </div>

        <div className="wb-modal-foot">
          <span style={{ fontSize: 11.5, color: 'var(--color-text-secondary)' }}>
            导入后自动加入左侧项目栏并开启每轮对话前自动快照保护
          </span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="wb-btn-secondary" onClick={closeImportModal}>
              取消
            </button>
            <button
              type="button"
              className="wb-btn-primary"
              disabled={importing}
              onClick={() => void handleConfirmImport()}
            >
              {importing ? '导入中…' : tab === 'blank' ? '创建空白 Demo' : '确认导入并打开'}
            </button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
