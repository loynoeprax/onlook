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
    <div className="wb-card wb-guard-banner">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <div style={{ fontWeight: 600 }}>Diff Guard Alert: {diffReport.summary}</div>
        <div style={{ display: 'flex', gap: 6 }}>
          {latestCp && (
            <button
              type="button"
              className="wb-btn-danger"
              onClick={async () => {
                const res = await revertCheckpoint(latestCp.id);
                setNotice(res.ok ? `Reverted last turn (checkpoint ${latestCp.ref.slice(0, 8)})` : res.error ?? 'Revert failed');
              }}
            >
              Undo Last Turn
            </button>
          )}
          <button type="button" className="wb-btn-secondary" onClick={() => void refreshDiff()}>
            Re-check
          </button>
        </div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {diffReport.files
          .filter((file) => file.status !== 'ok')
          .map((file) => (
            <div key={file.path} className="wb-guard-file-row">
              <div>
                <span className="wb-mono" style={{ fontWeight: 600 }}>
                  {file.path}
                </span>{' '}
                <span>(+{file.added} / -{file.deleted})</span>
                {file.reason ? <span> — {file.reason}</span> : null}
              </div>
              {latestCp && (
                <button
                  type="button"
                  className="wb-btn-danger"
                  onClick={async () => {
                    const res = await revertCheckpoint(latestCp.id, file.path);
                    setNotice(res.ok ? `Reverted ${file.path}` : res.error ?? 'Revert failed');
                  }}
                >
                  Revert File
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
  const activeTask = profile?.tasks?.find((item) => item.id === profile.activeTaskId) ?? profile?.tasks?.[0];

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
        text: `Generate an interactive desktop (1440×900) and mobile (390×844) prototype on the canvas based on the following requirements:\n\n${summary.trim()}${acLines ? `\n\nAcceptance Criteria:\n${acLines}` : ''}`,
      });
    }
  };

  return (
    <div className="wb-stage-scroll">
      <div className="wb-stage-inner">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 16, fontWeight: 650 }}>Requirements & Project Constraints</span>
              {activeTask && (
                <span className="wb-badge wb-badge-neutral">{activeTask.title}</span>
              )}
            </div>
            <div style={{ color: 'var(--color-text-secondary)', marginTop: 2 }}>
              Define goals and acceptance criteria for this task, then hand off directly to Project Chat to generate an interactive prototype on the Design canvas.
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="wb-btn-secondary" onClick={() => openSettingsModal('project')}>
              Branch & Guard
            </button>
            <button type="button" className="wb-btn-primary" onClick={() => void handleSendToDesign()}>
              Generate Design Canvas →
            </button>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10 }}>
          <div className="wb-card">
            <span style={{ color: 'var(--color-text-secondary)' }}>Repository & Branch</span>
            <span className="wb-mono" style={{ fontWeight: 600 }}>
              {workspace?.sourceRepoName ?? 'Untitled'} @ {workspace?.branchName || 'local'}
            </span>
          </div>
          <div className="wb-card">
            <span style={{ color: 'var(--color-text-secondary)' }}>Code Protection</span>
            <span className="wb-badge wb-badge-ok" style={{ alignSelf: 'flex-start' }}>
              {profile?.designWritePolicy === 'sandbox'
                ? 'Sandbox Isolation (Safe)'
                : profile?.designWritePolicy === 'targeted'
                  ? 'Targeted Edits'
                  : 'Free Rewrite'}
            </span>
          </div>
          <div className="wb-card">
            <span style={{ color: 'var(--color-text-secondary)' }}>Design System Spec</span>
            <span className="wb-mono" style={{ fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {profile?.designSpecPath || 'Not bound (configure in Project Settings)'}
            </span>
          </div>
        </div>

        <div className="wb-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontWeight: 600 }}>Objective & Scope</span>
            <button
              type="button"
              className="wb-btn-secondary"
              onClick={() => void saveProfile({ requirementSummary: summary })}
            >
              Save Notes
            </button>
          </div>
          <textarea
            className="wb-textarea"
            rows={5}
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            placeholder="Describe the user workflow, key fields, and layout requirements for Desktop (1440×900) and Mobile (390×844)…"
          />
        </div>

        <div className="wb-card">
          <div style={{ fontWeight: 600 }}>Acceptance Criteria (verified in Test stage)</div>
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              className="wb-input"
              style={{ flex: 1 }}
              value={newAc}
              onChange={(e) => setNewAc(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleAddCriterion();
              }}
              placeholder="Add an acceptance criterion, e.g. Total weight recalculates live and mobile has zero horizontal overflow"
            />
            <select
              className="wb-select"
              style={{ width: 148 }}
              value={newTarget}
              onChange={(e) => setNewTarget(e.target.value as 'both' | 'desktop' | 'mobile')}
            >
              <option value="both">Desktop + Mobile</option>
              <option value="desktop">Desktop</option>
              <option value="mobile">Mobile</option>
            </select>
            <button type="button" className="wb-btn-secondary" onClick={() => void handleAddCriterion()}>
              + Add
            </button>
          </div>
          {criteria.length === 0 ? (
            <div style={{ color: 'var(--color-text-secondary)' }}>No acceptance criteria yet. Add one above to track verification.</div>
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
                      {item.target === 'both' ? 'Both' : item.target === 'desktop' ? 'Desktop' : 'Mobile'}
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
                      Remove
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
          <span style={{ fontWeight: 600 }}>Source Code & Diff Guard</span>
          <span className={diffReport?.hasRisk ? 'wb-badge wb-badge-danger' : 'wb-badge wb-badge-ok'}>
            {diffReport?.summary ?? 'Analyzing workspace diff…'}
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button type="button" className="wb-btn-secondary" onClick={() => void refreshDiff()}>
            Refresh Diff
          </button>
          <button type="button" className="wb-btn-secondary" onClick={() => void createCheckpoint('Manual build checkpoint')}>
            Save Snapshot
          </button>
          {latestCp && (
            <button type="button" className="wb-btn-danger" onClick={() => void revertCheckpoint(latestCp.id)}>
              Undo Last Turn
            </button>
          )}
          <button type="button" className="wb-btn-primary" onClick={() => void setStage('preview')}>
            Open Preview →
          </button>
        </div>
      </div>

      {diffReport?.hasRisk && (
        <div style={{ padding: '10px 14px 0', flexShrink: 0 }}>
          <DiffGuardBanner />
        </div>
      )}

      <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', overflow: 'hidden' }}>
        <CodePanelSurface defaultScope="all" />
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
            <div style={{ fontSize: 16, fontWeight: 650 }}>Dual-Viewport Live Preview</div>
            <div style={{ color: 'var(--color-text-secondary)', marginTop: 2 }}>
              Reuses the active Onlook Dev Server ({previewUrl || 'No local server running'}) to compare desktop and mobile side by side.
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="wb-btn-secondary" onClick={() => void setStage('design')}>
              Back to Design Canvas
            </button>
            <button type="button" className="wb-btn-primary" onClick={() => void setStage('test')}>
              Run Verification →
            </button>
          </div>
        </div>

        {!previewUrl ? (
          <div className="wb-card" style={{ alignItems: 'center', padding: 36, textAlign: 'center' }}>
            <div style={{ fontWeight: 600 }}>No Local Preview Server Running</div>
            <div style={{ color: 'var(--color-text-secondary)' }}>
              Switch to the Design canvas to start the dev server from the bottom toolbar, or ask Project Chat to start it.
            </div>
          </div>
        ) : (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 18, alignItems: 'flex-start' }}>
            <div className="wb-card" style={{ flex: '1 1 640px', minWidth: 320, padding: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontWeight: 600 }}>Desktop Viewport (1440×900)</span>
                <span className="wb-mono" style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>
                  {previewUrl}
                </span>
              </div>
              <webview
                key={`desktop-${previewUrl}`}
                src={previewUrl}
                partition="persist:studio-frames"
                style={{
                  display: 'inline-flex',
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
                <span style={{ fontWeight: 600 }}>Mobile Viewport (390×844)</span>
                <span className="wb-badge wb-badge-info">390px</span>
              </div>
              <webview
                key={`mobile-${previewUrl}`}
                src={previewUrl}
                partition="persist:studio-frames"
                style={{
                  display: 'inline-flex',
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
  const [verifyDraft, setVerifyDraft] = useState(profile?.verifyCommand ?? '');

  useEffect(() => {
    setVerifyDraft(profile?.verifyCommand ?? '');
  }, [profile?.workspacePath, profile?.verifyCommand]);

  const handleSendFailureToAi = (): void => {
    if (!verifyResult || verifyResult.ok) return;
    void submitChatPrompt({
      text: `Verification command \`${verifyResult.command}\` failed (exit code ${verifyResult.exitCode}). Diagnose and fix the errors while preserving existing business logic:\n\n\`\`\`\n${verifyResult.output.slice(0, 2400)}\n\`\`\``,
    });
  };

  const handleRunChecks = async (): Promise<void> => {
    const trimmed = verifyDraft.trim();
    if (profile && trimmed !== profile.verifyCommand) {
      await saveProfile({ verifyCommand: trimmed });
    }
    await refreshDiff();
    await runVerify(trimmed);
  };

  return (
    <div className="wb-stage-scroll">
      <div className="wb-stage-inner">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div>
            <div style={{ fontSize: 16, fontWeight: 650 }}>Automated Checks & Diff Guard</div>
            <div style={{ color: 'var(--color-text-secondary)', marginTop: 2 }}>
              Run typecheck/test commands, verify protected files and deletion ratios, and sign off acceptance criteria.
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="wb-btn-secondary"
              disabled={isVerifying}
              onClick={() => void handleRunChecks()}
            >
              {isVerifying ? 'Running Checks…' : 'Run All Checks'}
            </button>
            <button type="button" className="wb-btn-primary" onClick={() => void setStage('release')}>
              Proceed to Release →
            </button>
          </div>
        </div>

        <DiffGuardBanner />

        <div className="wb-card">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontWeight: 600 }}>Command Output</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: '0 1 420px' }}>
              <input
                className="wb-input wb-mono"
                style={{ height: 28, fontSize: 11.5 }}
                value={verifyDraft}
                onChange={(e) => setVerifyDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleRunChecks();
                }}
                placeholder="e.g. node --check server.mjs or pnpm tsc --noEmit"
              />
              <button
                type="button"
                className="wb-btn-secondary"
                style={{ height: 28, flexShrink: 0 }}
                onClick={() => void saveProfile({ verifyCommand: verifyDraft.trim() })}
              >
                Save
              </button>
            </div>
          </div>
          {!verifyResult ? (
            <div style={{ color: 'var(--color-text-secondary)' }}>No checks run yet. Click &ldquo;Run All Checks&rdquo; to verify the workspace.</div>
          ) : (
            <>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span className={verifyResult.ok ? 'wb-badge wb-badge-ok' : 'wb-badge wb-badge-danger'}>
                  {verifyResult.ok ? `Passed (${verifyResult.durationMs}ms)` : `Failed (exit code ${verifyResult.exitCode})`}
                </span>
                {!verifyResult.ok && (
                  <button type="button" className="wb-btn-primary" onClick={handleSendFailureToAi}>
                    Send Error to AI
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
          <div style={{ fontWeight: 600 }}>Acceptance Criteria ({criteria.length})</div>
          {criteria.length === 0 ? (
            <div style={{ color: 'var(--color-text-secondary)' }}>Add acceptance criteria in the Requirements stage to track pass/fail sign-off here.</div>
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
                  style={{ width: 108, height: 28 }}
                  value={item.status}
                  onChange={(e) =>
                    void saveProfile({
                      acceptanceCriteria: criteria.map((c) =>
                        c.id === item.id ? { ...c, status: e.target.value as AcceptanceCriterion['status'] } : c,
                      ),
                    })
                  }
                >
                  <option value="pending">Pending</option>
                  <option value="passed">Passed</option>
                  <option value="failed">Failed</option>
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
        setResultText(res.message ?? 'Committed successfully.');
        setCommitMessage('');
        await refreshDiff();
      } else {
        setResultText(`Commit failed: ${res.error ?? 'Unknown error'}`);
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
      const created = await studio().artifactCreate({ title: `${workspace.workspaceName} · Design Asset` });
      if ('ok' in created && created.ok) {
        setResultText(`Saved design asset (ID: ${created.artifact.id}). Reusable across projects in Design → Samples.`);
      } else {
        setResultText('Failed to save design asset. Check the active canvas state.');
      }
    } finally {
      setSavingAsset(false);
    }
  };

  return (
    <div className="wb-stage-scroll">
      <div className="wb-stage-inner">
        <div>
          <div style={{ fontSize: 16, fontWeight: 650 }}>Release & Design Assets</div>
          <div style={{ color: 'var(--color-text-secondary)', marginTop: 2 }}>
            Review changed files, commit and push to the bound branch, and save finalized screens to the global Design Assets library.
          </div>
        </div>

        <DiffGuardBanner />

        <div className="wb-card">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontWeight: 600 }}>1. Commit Changes to Bound Branch</span>
            <span className="wb-badge wb-badge-neutral wb-mono">
              {diffReport?.branch || workspace?.branchName || 'main'} · {diffReport?.files.length ?? 0} changed files
            </span>
          </div>
          <input
            className="wb-input"
            value={commitMessage}
            onChange={(e) => setCommitMessage(e.target.value)}
            placeholder={`e.g. feat(${workspace?.sourceRepoName ?? 'studio'}): ship desktop and mobile UI`}
          />
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="wb-btn-primary"
              disabled={committing}
              onClick={() => void handleCommit(true)}
            >
              {committing ? 'Committing…' : 'Commit & Push'}
            </button>
            <button
              type="button"
              className="wb-btn-secondary"
              disabled={committing}
              onClick={() => void handleCommit(false)}
            >
              Commit Locally
            </button>
          </div>
        </div>

        <div className="wb-card">
          <div style={{ fontWeight: 600 }}>2. Save to Global Design Assets (Samples)</div>
          <div style={{ color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
            Stored independently of individual repository Git history so any project can reuse these screens on the Design canvas.
          </div>
          <div>
            <button
              type="button"
              className="wb-btn-secondary"
              disabled={savingAsset}
              onClick={() => void handleSaveAsset()}
            >
              {savingAsset ? 'Saving…' : 'Save as Design Asset'}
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
