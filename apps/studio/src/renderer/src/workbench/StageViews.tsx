import { useEffect, useState } from 'react';
import type { AcceptanceCriterion, WorkbenchStage } from '@studio/events';
import { CodePanelSurface } from '../code/CodePanelSurface.js';
import { useCanvasStore } from '../canvas/store.js';
import { useWorkspaceStore } from '../workspace/store.js';
import { useServerStore } from '../server/store.js';
import { submitChatPrompt } from '../chat/submitRegistry.js';
import { studio } from '../bridge.js';
import { useWorkbenchStore } from './store.js';
import './workbench.css';

function DiffGuardBanner(): React.JSX.Element | null {
  const diffReport = useWorkbenchStore((s) => s.diffReport);
  const checkpoints = useWorkbenchStore((s) => s.checkpoints);
  const revertCheckpoint = useWorkbenchStore((s) => s.revertCheckpoint);
  const refreshDiff = useWorkbenchStore((s) => s.refreshDiff);
  const [notice, setNotice] = useState<string | null>(null);

  if (!diffReport || !diffReport.hasRisk) return null;
  const latestCp = checkpoints[0];

  return (
    <div
      className="wb-card"
      style={{
        borderColor: 'rgba(244, 63, 94, 0.35)',
        background: 'rgba(244, 63, 94, 0.10)',
        color: '#fda4af',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <div style={{ fontWeight: 600 }}>代码防误删告警：{diffReport.summary}</div>
        <div style={{ display: 'flex', gap: 6 }}>
          {latestCp && (
            <button
              type="button"
              className="wb-btn-danger"
              onClick={async () => {
                const res = await revertCheckpoint(latestCp.id);
                setNotice(res.ok ? `已一键撤销本轮改动（快照 ${latestCp.ref.slice(0, 8)}）` : res.error ?? '回滚失败');
              }}
            >
              一键撤销本轮改动
            </button>
          )}
          <button type="button" className="wb-btn-secondary" onClick={() => void refreshDiff()}>
            重新检测
          </button>
        </div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {diffReport.files
          .filter((file) => file.status !== 'ok')
          .map((file) => (
            <div
              key={file.path}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                fontSize: 11.5,
                padding: '4px 8px',
                borderRadius: 6,
                background: 'rgba(255,255,255,0.75)',
              }}
            >
              <div>
                <span className="wb-mono" style={{ fontWeight: 600 }}>
                  {file.path}
                </span>{' '}
                <span>（+{file.added} / -{file.deleted}）</span>
                {file.reason ? <span> — {file.reason}</span> : null}
              </div>
              {latestCp && (
                <button
                  type="button"
                  className="wb-btn-danger"
                  onClick={async () => {
                    const res = await revertCheckpoint(latestCp.id, file.path);
                    setNotice(res.ok ? `已单独回滚 ${file.path}` : res.error ?? '回滚失败');
                  }}
                >
                  仅回滚此文件
                </button>
              )}
            </div>
          ))}
      </div>
      {notice && <div style={{ fontSize: 11.5, fontWeight: 500 }}>{notice}</div>}
    </div>
  );
}

function DemandStageView(): React.JSX.Element {
  const profile = useWorkbenchStore((s) => s.profile);
  const saveProfile = useWorkbenchStore((s) => s.saveProfile);
  const setStage = useWorkbenchStore((s) => s.setStage);
  const openSettingsModal = useWorkbenchStore((s) => s.openSettingsModal);
  const workspace = useWorkspaceStore((s) => s.workspace);

  const [summary, setSummary] = useState(profile?.requirementSummary ?? '');
  const [newAc, setNewAc] = useState('');
  const [newTarget, setNewTarget] = useState<'both' | 'desktop' | 'mobile'>('both');

  useEffect(() => {
    setSummary(profile?.requirementSummary ?? '');
  }, [profile?.workspacePath, profile?.requirementSummary]);

  const criteria = profile?.acceptanceCriteria ?? [];

  const handleAddCriterion = async (): Promise<void> => {
    if (!newAc.trim() || !profile) return;
    const item: AcceptanceCriterion = {
      id: `ac-${Date.now()}`,
      text: newAc.trim(),
      target: newTarget,
      status: 'pending',
    };
    await saveProfile({ acceptanceCriteria: [...criteria, item] });
    setNewAc('');
  };

  const handleSendToDesign = async (): Promise<void> => {
    await saveProfile({ requirementSummary: summary });
    await setStage('design');
    if (summary.trim()) {
      const acLines = criteria.map((c, idx) => `${idx + 1}. [${c.target}] ${c.text}`).join('\n');
      void submitChatPrompt({
        text: `基于以下需求在画布中生成可交互双端原型（桌面 1440×900 与移动 390×844）：\n\n${summary.trim()}${acLines ? `\n\n验收条件：\n${acLines}` : ''}`,
      });
    }
  };

  return (
    <div className="wb-stage-scroll">
      <div className="wb-stage-inner">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div>
            <div style={{ fontSize: 16, fontWeight: 650 }}>需求规格与项目约束</div>
            <div style={{ color: 'var(--color-text-secondary)', marginTop: 2 }}>
              定义目标与验收条件后，直接交由右侧同一条 Project Chat 在「设计」画布中生成可交互双端 Demo。
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="wb-btn-secondary" onClick={() => openSettingsModal('project')}>
              分支与保护设置
            </button>
            <button type="button" className="wb-btn-primary" onClick={() => void handleSendToDesign()}>
              生成设计画布 →
            </button>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10 }}>
          <div className="wb-card">
            <span style={{ color: 'var(--color-text-secondary)' }}>绑定仓库与分支</span>
            <span className="wb-mono" style={{ fontWeight: 600 }}>
              {workspace?.sourceRepoName ?? '未命名'} @ {workspace?.branchName || 'local'}
            </span>
          </div>
          <div className="wb-card">
            <span style={{ color: 'var(--color-text-secondary)' }}>设计阶段代码保护</span>
            <span className="wb-badge wb-badge-ok" style={{ alignSelf: 'flex-start' }}>
              {profile?.designWritePolicy === 'sandbox'
                ? '沙箱隔离（不覆写旧业务页）'
                : profile?.designWritePolicy === 'targeted'
                  ? '局部精修模式'
                  : '自由探索模式'}
            </span>
          </div>
          <div className="wb-card">
            <span style={{ color: 'var(--color-text-secondary)' }}>绑定设计规范</span>
            <span className="wb-mono" style={{ fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {profile?.designSpecPath || '未绑定（可在项目配置中指定）'}
            </span>
          </div>
        </div>

        <div className="wb-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontWeight: 600 }}>业务目标说明</span>
            <button
              type="button"
              className="wb-btn-secondary"
              onClick={() => void saveProfile({ requirementSummary: summary })}
            >
              保存说明
            </button>
          </div>
          <textarea
            className="wb-textarea"
            rows={5}
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            placeholder="例如：新增多箱发货称重界面，仓库逐箱录入毛重后实时汇总总重量，同时适配桌面端 1440×900 与移动端 390×844…"
          />
        </div>

        <div className="wb-card">
          <div style={{ fontWeight: 600 }}>可验证验收条件（AC · 测试阶段逐条核验）</div>
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              className="wb-input"
              style={{ flex: 1 }}
              value={newAc}
              onChange={(e) => setNewAc(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleAddCriterion();
              }}
              placeholder="新增一条验收条件，如：删除第二箱后总重量立即更新且移动端零横向溢出"
            />
            <select
              className="wb-select"
              style={{ width: 110 }}
              value={newTarget}
              onChange={(e) => setNewTarget(e.target.value as 'both' | 'desktop' | 'mobile')}
            >
              <option value="both">双端</option>
              <option value="desktop">桌面端</option>
              <option value="mobile">移动端</option>
            </select>
            <button type="button" className="wb-btn-primary" onClick={() => void handleAddCriterion()}>
              + 添加
            </button>
          </div>
          {criteria.length === 0 ? (
            <div style={{ color: 'var(--color-text-secondary)' }}>暂无验收条件，可在上方添加。</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {criteria.map((item) => (
                <div
                  key={item.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    padding: '7px 10px',
                    borderRadius: 7,
                    border: '1px solid var(--color-border, #e4e4e7)',
                  }}
                >
                  <span>{item.text}</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span className="wb-badge wb-badge-neutral">
                      {item.target === 'both' ? '双端' : item.target === 'desktop' ? '桌面' : '移动'}
                    </span>
                    <button
                      type="button"
                      className="wb-btn-secondary"
                      onClick={() =>
                        void saveProfile({
                          acceptanceCriteria: criteria.filter((c) => c.id !== item.id),
                        })
                      }
                    >
                      移除
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function DevelopStageView(): React.JSX.Element {
  const diffReport = useWorkbenchStore((s) => s.diffReport);
  const checkpoints = useWorkbenchStore((s) => s.checkpoints);
  const refreshDiff = useWorkbenchStore((s) => s.refreshDiff);
  const createCheckpoint = useWorkbenchStore((s) => s.createCheckpoint);
  const revertCheckpoint = useWorkbenchStore((s) => s.revertCheckpoint);
  const setStage = useWorkbenchStore((s) => s.setStage);

  const latestCp = checkpoints[0];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <div
        style={{
          padding: '8px 14px',
          borderBottom: '1px solid var(--color-border, #e4e4e7)',
          background: 'var(--studio-surface, #ffffff)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontWeight: 600 }}>源码开发与变更保护</span>
          <span className={diffReport?.hasRisk ? 'wb-badge wb-badge-danger' : 'wb-badge wb-badge-ok'}>
            {diffReport?.summary ?? '正在分析工作区变更…'}
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button type="button" className="wb-btn-secondary" onClick={() => void refreshDiff()}>
            刷新 Diff
          </button>
          <button type="button" className="wb-btn-secondary" onClick={() => void createCheckpoint('开发阶段手动快照')}>
            保存快照
          </button>
          {latestCp && (
            <button type="button" className="wb-btn-danger" onClick={() => void revertCheckpoint(latestCp.id)}>
              撤销本轮改动
            </button>
          )}
          <button type="button" className="wb-btn-primary" onClick={() => void setStage('preview')}>
            去双端预览 →
          </button>
        </div>
      </div>

      {diffReport?.hasRisk && (
        <div style={{ padding: '10px 14px 0', flexShrink: 0 }}>
          <DiffGuardBanner />
        </div>
      )}

      <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', overflow: 'hidden' }}>
        <CodePanelSurface />
      </div>
    </div>
  );
}

function PreviewStageView(): React.JSX.Element {
  const doc = useCanvasStore((s) => s.doc);
  const servers = useServerStore((s) => s.entries);
  const setStage = useWorkbenchStore((s) => s.setStage);

  const frameUrls = Object.values(doc?.nodes ?? {})
    .filter((node) => node.kind === 'browser' && typeof node.content.homeUrl === 'string' && node.content.homeUrl.length > 0)
    .map((node) => (node.kind === 'browser' ? node.content.homeUrl : ''));
  const serverUrls = servers
    .filter((entry) => typeof entry.port === 'number' && entry.port > 0)
    .map((entry) => `http://127.0.0.1:${String(entry.port)}`);
  const previewUrl = frameUrls[0] ?? serverUrls[0] ?? '';

  return (
    <div className="wb-stage-scroll">
      <div style={{ maxWidth: 1240, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div>
            <div style={{ fontSize: 16, fontWeight: 650 }}>双端纯净交互预览</div>
            <div style={{ color: 'var(--color-text-secondary)', marginTop: 2 }}>
              复用当前 Onlook Dev Server（{previewUrl || '尚未启动本地预览服务'}），同屏对照桌面端与移动端实机效果。
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="wb-btn-secondary" onClick={() => void setStage('design')}>
              返回画布点选修改
            </button>
            <button type="button" className="wb-btn-primary" onClick={() => void setStage('test')}>
              进入测试校验 →
            </button>
          </div>
        </div>

        {!previewUrl ? (
          <div className="wb-card" style={{ alignItems: 'center', padding: 36, textAlign: 'center' }}>
            <div style={{ fontWeight: 600 }}>当前项目尚未运行本地预览服务</div>
            <div style={{ color: 'var(--color-text-secondary)' }}>
              请切回「设计」画布底部工具条点击启动服务，或在右侧 Project Chat 让 AI 启动本地 Dev Server。
            </div>
          </div>
        ) : (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 18, alignItems: 'flex-start' }}>
            <div className="wb-card" style={{ flex: '1 1 640px', minWidth: 320, padding: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontWeight: 600 }}>桌面端视图（1440×900 比例）</span>
                <span className="wb-mono" style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>
                  {previewUrl}
                </span>
              </div>
              <iframe
                src={previewUrl}
                title="桌面端预览"
                style={{
                  width: '100%',
                  height: 540,
                  border: '1px solid var(--color-border, #e4e4e7)',
                  borderRadius: 8,
                  background: '#ffffff',
                }}
              />
            </div>

            <div className="wb-card" style={{ width: 412, flex: '0 0 auto', padding: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontWeight: 600 }}>移动端实机宽度（390×844）</span>
                <span className="wb-badge wb-badge-info">390px</span>
              </div>
              <iframe
                src={previewUrl}
                title="移动端预览"
                style={{
                  width: 390,
                  height: 540,
                  border: '1px solid var(--color-border, #e4e4e7)',
                  borderRadius: 12,
                  background: '#ffffff',
                }}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function TestStageView(): React.JSX.Element {
  const profile = useWorkbenchStore((s) => s.profile);
  const saveProfile = useWorkbenchStore((s) => s.saveProfile);
  const verifyResult = useWorkbenchStore((s) => s.verifyResult);
  const isVerifying = useWorkbenchStore((s) => s.isVerifying);
  const runVerify = useWorkbenchStore((s) => s.runVerify);
  const refreshDiff = useWorkbenchStore((s) => s.refreshDiff);
  const setStage = useWorkbenchStore((s) => s.setStage);

  const criteria = profile?.acceptanceCriteria ?? [];

  const handleSendFailureToAi = (): void => {
    if (!verifyResult || verifyResult.ok) return;
    void submitChatPrompt({
      text: `校验命令 \`${verifyResult.command}\` 执行失败（退出码 ${verifyResult.exitCode}），请定位并修复报错，注意保留既有业务逻辑：\n\n\`\`\`\n${verifyResult.output.slice(0, 2400)}\n\`\`\``,
    });
  };

  return (
    <div className="wb-stage-scroll">
      <div className="wb-stage-inner">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div>
            <div style={{ fontSize: 16, fontWeight: 650 }}>自动化校验与代码防误删核验</div>
            <div style={{ color: 'var(--color-text-secondary)', marginTop: 2 }}>
              执行类型检查/构建命令、复核受保护文件与删减比例，并逐条签收验收条件。
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="wb-btn-secondary"
              disabled={isVerifying}
              onClick={async () => {
                await refreshDiff();
                await runVerify();
              }}
            >
              {isVerifying ? '校验运行中…' : '运行全部校验'}
            </button>
            <button type="button" className="wb-btn-primary" onClick={() => void setStage('release')}>
              进入发布交付 →
            </button>
          </div>
        </div>

        <DiffGuardBanner />

        <div className="wb-card">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontWeight: 600 }}>命令校验结果</span>
            <span className="wb-mono" style={{ fontSize: 11.5, color: 'var(--color-text-secondary)' }}>
              {profile?.verifyCommand || 'npx tsc --noEmit'}
            </span>
          </div>
          {!verifyResult ? (
            <div style={{ color: 'var(--color-text-secondary)' }}>尚未运行本轮校验，点击右上角「运行全部校验」立即检测。</div>
          ) : (
            <>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span className={verifyResult.ok ? 'wb-badge wb-badge-ok' : 'wb-badge wb-badge-danger'}>
                  {verifyResult.ok ? `校验通过（${verifyResult.durationMs}ms）` : `校验失败（退出码 ${verifyResult.exitCode}）`}
                </span>
                {!verifyResult.ok && (
                  <button type="button" className="wb-btn-primary" onClick={handleSendFailureToAi}>
                    一键交给右侧 AI 修复
                  </button>
                )}
              </div>
              <pre
                className="wb-mono"
                style={{
                  margin: 0,
                  padding: 10,
                  borderRadius: 8,
                  background: 'var(--studio-ground, #f4f4f5)',
                  maxHeight: 240,
                  overflow: 'auto',
                  whiteSpace: 'pre-wrap',
                  fontSize: 11.5,
                }}
              >
                {verifyResult.output}
              </pre>
            </>
          )}
        </div>

        <div className="wb-card">
          <div style={{ fontWeight: 600 }}>验收条件核对（{criteria.length}）</div>
          {criteria.length === 0 ? (
            <div style={{ color: 'var(--color-text-secondary)' }}>可在「需求」阶段添加验收条件，在此逐条标记通过或失败。</div>
          ) : (
            criteria.map((item) => (
              <div
                key={item.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  padding: '7px 10px',
                  borderRadius: 7,
                  border: '1px solid var(--color-border, #e4e4e7)',
                }}
              >
                <span>{item.text}</span>
                <select
                  className="wb-select"
                  style={{ width: 100, height: 28 }}
                  value={item.status}
                  onChange={(e) =>
                    void saveProfile({
                      acceptanceCriteria: criteria.map((c) =>
                        c.id === item.id ? { ...c, status: e.target.value as AcceptanceCriterion['status'] } : c,
                      ),
                    })
                  }
                >
                  <option value="pending">待核验</option>
                  <option value="passed">已通过</option>
                  <option value="failed">未通过</option>
                </select>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

function ReleaseStageView(): React.JSX.Element {
  const workspace = useWorkspaceStore((s) => s.workspace);
  const diffReport = useWorkbenchStore((s) => s.diffReport);
  const refreshDiff = useWorkbenchStore((s) => s.refreshDiff);
  const [commitMessage, setCommitMessage] = useState('');
  const [committing, setCommitting] = useState(false);
  const [resultText, setResultText] = useState<string | null>(null);
  const [savingAsset, setSavingAsset] = useState(false);

  const handleCommit = async (push: boolean): Promise<void> => {
    if (!workspace) return;
    setCommitting(true);
    setResultText(null);
    try {
      const res = await studio().workbenchCommit({
        workspacePath: workspace.workspacePath,
        message: commitMessage.trim() || `feat: update ${workspace.workspaceName}`,
        push,
      });
      if (res.ok) {
        setResultText(res.message ?? '提交成功');
        setCommitMessage('');
        await refreshDiff();
      } else {
        setResultText(`提交失败：${res.error ?? '未知错误'}`);
      }
    } finally {
      setCommitting(false);
    }
  };

  const handleSaveAsset = async (): Promise<void> => {
    if (!workspace) return;
    setSavingAsset(true);
    setResultText(null);
    try {
      const created = await studio().artifactCreate({ title: `${workspace.workspaceName} · 设计资产` });
      if ('ok' in created && created.ok) {
        setResultText(`已沉淀新设计资产条目（ID: ${created.artifact.id}），可在「设计 → 样稿库」跨项目复用。`);
      } else {
        setResultText('沉淀设计资产失败，请检查当前画布状态。');
      }
    } finally {
      setSavingAsset(false);
    }
  };

  return (
    <div className="wb-stage-scroll">
      <div className="wb-stage-inner">
        <div>
          <div style={{ fontSize: 16, fontWeight: 650 }}>发布交付与设计资产沉淀</div>
          <div style={{ color: 'var(--color-text-secondary)', marginTop: 2 }}>
            核对最终变更文件，提交到当前绑定分支，并将定版界面沉淀到全局设计资产库。
          </div>
        </div>

        <DiffGuardBanner />

        <div className="wb-card">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontWeight: 600 }}>1. 提交代码到绑定分支</span>
            <span className="wb-badge wb-badge-neutral wb-mono">
              {diffReport?.branch || workspace?.branchName || 'main'} · {diffReport?.files.length ?? 0} 个文件改动
            </span>
          </div>
          <input
            className="wb-input"
            value={commitMessage}
            onChange={(e) => setCommitMessage(e.target.value)}
            placeholder={`例如：feat(${workspace?.sourceRepoName ?? 'studio'}): 完成双端界面设计与开发闭环`}
          />
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="wb-btn-primary"
              disabled={committing}
              onClick={() => void handleCommit(true)}
            >
              {committing ? '提交中…' : '提交并推送远端'}
            </button>
            <button
              type="button"
              className="wb-btn-secondary"
              disabled={committing}
              onClick={() => void handleCommit(false)}
            >
              仅本地提交
            </button>
          </div>
        </div>

        <div className="wb-card">
          <div style={{ fontWeight: 600 }}>2. 沉淀设计资产到全局 Samples 库</div>
          <div style={{ color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
            独立于单个仓库 Git 历史保存，后续在任意项目的「设计」画布中都可直接拖入参考或复用。
          </div>
          <div>
            <button
              type="button"
              className="wb-btn-secondary"
              disabled={savingAsset}
              onClick={() => void handleSaveAsset()}
            >
              {savingAsset ? '沉淀中…' : '一键沉淀为设计资产'}
            </button>
          </div>
        </div>

        {resultText && (
          <div className="wb-badge wb-badge-info" style={{ padding: '8px 12px', whiteSpace: 'normal' }}>
            {resultText}
          </div>
        )}
      </div>
    </div>
  );
}

export function WorkbenchStageOverlay({ stage }: { stage: WorkbenchStage }): React.JSX.Element | null {
  if (stage === 'design') return null;

  return (
    <div className="wb-stage-surface" data-testid={`workbench-stage-${stage}`}>
      {stage === 'demand' && <DemandStageView />}
      {stage === 'develop' && <DevelopStageView />}
      {stage === 'preview' && <PreviewStageView />}
      {stage === 'test' && <TestStageView />}
      {stage === 'release' && <ReleaseStageView />}
    </div>
  );
}
