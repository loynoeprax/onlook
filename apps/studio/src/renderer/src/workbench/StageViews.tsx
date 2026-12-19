import { Tooltip } from '@astryxdesign/core/Tooltip';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { AcceptanceCriterion, LivingSpec, WorkbenchStage } from '@studio/events';
import {
  GlyphLoadingCircle,
  GlyphPlay,
  GlyphReload,
  GlyphSnapshot,
  GlyphStageBuild,
  GlyphStageDesign,
  GlyphStagePreview,
  GlyphStageRelease,
  GlyphStageTest,
  GlyphUndo,
} from '../icons/glyphs.js';
import { CodePanelSurface } from '../code/CodePanelSurface.js';
import { useCodeStore } from '../code/store.js';
import { LivingSpecStudio } from './LivingSpecStudio.js';
import { BuildProductionCockpit } from './BuildProductionCockpit.js';
import { BuildBlueprintStudio } from './BuildBlueprintStudio.js';
import {
  applyVerificationStatusUpdate,
  deriveSpecCriteria,
  mergeVerificationChecklist,
  withBlueprintDefaults,
  type MergedVerificationItem,
} from './specCriteria.js';
import { RailActivityGlyph, RailBlueprintGlyph } from './RailGlyphs.js';
import { useProductionStore } from './productionStore.js';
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

function DevelopStageView(): React.JSX.Element {
  const diffReport = useWorkbenchStore((s) => s.diffReport);
  const checkpoints = useWorkbenchStore((s) => s.checkpoints);
  const refreshDiff = useWorkbenchStore((s) => s.refreshDiff);
  const createCheckpoint = useWorkbenchStore((s) => s.createCheckpoint);
  const revertCheckpoint = useWorkbenchStore((s) => s.revertCheckpoint);
  const setStage = useWorkbenchStore((s) => s.setStage);
  const isProducing = useProductionStore((s) => s.isStreaming);
  const hasCalls = useProductionStore((s) => s.toolCalls.length > 0);

  const [buildView, setBuildView] = useState<'blueprint' | 'production' | 'code'>(() =>
    isProducing || hasCalls ? 'production' : 'blueprint',
  );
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
          <span style={{ fontWeight: 600 }}>Build</span>
          {isProducing ? (
            <span className="wb-badge wb-badge-info" style={{ gap: 6 }}>
              <span className="wb-breathe-dot" style={{ width: 5.5, height: 5.5 }} aria-hidden="true" />
              <span>Producing</span>
            </span>
          ) : (
            <Tooltip content={diffReport?.summary ?? 'Analyzing workspace diff…'} placement="below">
              <span className={diffReport?.hasRisk ? 'wb-badge wb-badge-danger' : 'wb-badge wb-badge-ok'}>
                {diffReport
                  ? diffReport.hasRisk
                    ? 'Diff Risk'
                    : `${diffReport.files.length} changed`
                  : 'Checking…'}
              </span>
            </Tooltip>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <div className="wb-build-seg" role="tablist" aria-label="Build view">
            <Tooltip content="Technical Blueprint — Decisions, Cross-App, Framework & Data" placement="below">
              <button
                type="button"
                role="tab"
                className="wb-build-seg-btn"
                aria-selected={buildView === 'blueprint'}
                aria-label="Blueprint"
                data-active={buildView === 'blueprint' ? 'true' : undefined}
                data-testid="build-view-blueprint"
                onClick={() => setBuildView('blueprint')}
              >
                <RailBlueprintGlyph size={14} />
              </button>
            </Tooltip>
            <Tooltip content="AI Production Monitor" placement="below">
              <button
                type="button"
                role="tab"
                className="wb-build-seg-btn"
                aria-selected={buildView === 'production'}
                aria-label="Production"
                data-active={buildView === 'production' ? 'true' : undefined}
                data-testid="build-view-production"
                onClick={() => setBuildView('production')}
              >
                <RailActivityGlyph size={14} />
              </button>
            </Tooltip>
            <Tooltip content="Source Code Explorer" placement="below">
              <button
                type="button"
                role="tab"
                className="wb-build-seg-btn"
                aria-selected={buildView === 'code'}
                aria-label="Code"
                data-active={buildView === 'code' ? 'true' : undefined}
                data-testid="build-view-code"
                onClick={() => setBuildView('code')}
              >
                <GlyphStageBuild mode="raw" size={14} color="inherit" />
              </button>
            </Tooltip>
          </div>
          <Tooltip content="Refresh Diff" placement="below">
            <button
              type="button"
              className="wb-stage-icon-btn"
              aria-label="Refresh Diff"
              onClick={() => void refreshDiff()}
            >
              <GlyphReload mode="raw" size={15} color="inherit" />
            </button>
          </Tooltip>
          <Tooltip content="Save Snapshot" placement="below">
            <button
              type="button"
              className="wb-stage-icon-btn"
              aria-label="Save Snapshot"
              onClick={() => void createCheckpoint('Manual build checkpoint')}
            >
              <GlyphSnapshot mode="raw" size={15} color="inherit" />
            </button>
          </Tooltip>
          {latestCp && (
            <Tooltip content="Undo Last Turn" placement="below">
              <button
                type="button"
                className="wb-stage-icon-btn"
                data-tone="danger"
                aria-label="Undo Last Turn"
                onClick={() => void revertCheckpoint(latestCp.id)}
              >
                <GlyphUndo mode="raw" size={15} color="inherit" />
              </button>
            </Tooltip>
          )}
          <Tooltip content="Open Preview" placement="below">
            <button
              type="button"
              className="wb-stage-icon-btn"
              data-tone="primary"
              aria-label="Open Preview"
              onClick={() => void setStage('preview')}
            >
              <GlyphStagePreview mode="raw" size={16} color="inherit" />
            </button>
          </Tooltip>
        </div>
      </div>

      {diffReport?.hasRisk && (
        <div style={{ padding: '10px 14px 0', flexShrink: 0 }}>
          <DiffGuardBanner />
        </div>
      )}

      <div style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', overflow: 'hidden' }}>
        {buildView === 'blueprint' ? (
          <BuildBlueprintStudio onStartProduction={() => setBuildView('production')} />
        ) : buildView === 'production' ? (
          <BuildProductionCockpit
            onOpenFile={(filePath) => {
              void useCodeStore.getState().open(filePath);
              setBuildView('code');
            }}
          />
        ) : (
          <CodePanelSurface defaultScope="all" />
        )}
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
            <div style={{ fontSize: 16, fontWeight: 650 }}>Live Preview</div>
            <div style={{ color: 'var(--color-text-secondary)', marginTop: 2 }}>
              Compare desktop and mobile viewports live.
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <Tooltip content="Back to Design Canvas" placement="below">
              <button
                type="button"
                className="wb-stage-icon-btn"
                aria-label="Back to Design Canvas"
                onClick={() => void setStage('design')}
              >
                <GlyphStageDesign mode="raw" size={16} color="inherit" />
              </button>
            </Tooltip>
            <Tooltip content="Run Verification" placement="below">
              <button
                type="button"
                className="wb-stage-icon-btn"
                data-tone="primary"
                aria-label="Run Verification"
                onClick={() => void setStage('test')}
              >
                <GlyphStageTest mode="raw" size={16} color="inherit" />
              </button>
            </Tooltip>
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

  const activeTask = profile?.tasks?.find((item) => item.id === profile.activeTaskId) ?? profile?.tasks?.[0];
  const workspacePath = profile?.workspacePath ?? '';
  const taskId = activeTask?.id ?? 'main-task';
  const taskTitle = activeTask?.title ?? 'Main Task';

  const savedCriteria = profile?.acceptanceCriteria ?? [];
  const [spec, setSpec] = useState<LivingSpec | null>(null);
  const [sourceFilter, setSourceFilter] = useState<'all' | 'requirements' | 'blueprint' | 'failed'>('all');
  const [verifyDraft, setVerifyDraft] = useState(profile?.verifyCommand ?? '');

  const loadSpec = useCallback(async () => {
    if (!workspacePath) {
      setSpec(null);
      return;
    }
    try {
      const loaded = await studio().workbenchGetSpec({
        workspacePath,
        taskId,
        taskTitle,
        createIfMissing: false,
        ...(profile?.requirementSummary ? { summaryHint: profile.requirementSummary } : {}),
      });
      setSpec(withBlueprintDefaults(loaded));
    } catch {
      // Non-fatal; keep existing checklist visible.
    }
  }, [workspacePath, taskId, taskTitle, profile?.requirementSummary]);

  useEffect(() => {
    void loadSpec();
  }, [loadSpec]);

  useEffect(() => {
    if (!workspacePath) return;
    const offCode = studio().onCodeWritten(() => {
      void loadSpec();
    });
    const offSpec = studio().onSpecChanged((ev) => {
      if (ev.workspacePath === workspacePath && (!ev.taskId || ev.taskId === taskId)) {
        void loadSpec();
      }
    });
    return () => {
      offCode();
      offSpec();
    };
  }, [workspacePath, taskId, loadSpec]);

  useEffect(() => {
    setVerifyDraft(profile?.verifyCommand ?? '');
  }, [profile?.workspacePath, profile?.verifyCommand]);

  const checklist = useMemo(
    () => mergeVerificationChecklist(spec ? deriveSpecCriteria(spec) : [], savedCriteria),
    [spec, savedCriteria],
  );
  const passedCount = checklist.filter((item) => item.status === 'passed').length;
  const failedItems = checklist.filter((item) => item.status === 'failed');
  const reqCount = checklist.filter((item) => item.source === 'requirements').length;
  const bpCount = checklist.filter((item) => item.source === 'blueprint').length;
  const visibleChecklist = useMemo(() => {
    if (sourceFilter === 'requirements') return checklist.filter((item) => item.source === 'requirements');
    if (sourceFilter === 'blueprint') return checklist.filter((item) => item.source === 'blueprint');
    if (sourceFilter === 'failed') return checklist.filter((item) => item.status === 'failed');
    return checklist;
  }, [checklist, sourceFilter]);

  const handleStatusChange = (item: MergedVerificationItem, nextStatus: AcceptanceCriterion['status']): void => {
    void saveProfile({
      acceptanceCriteria: applyVerificationStatusUpdate(savedCriteria, item, nextStatus),
    });
  };

  const handleSendFailedCriteriaToAi = (): void => {
    if (failedItems.length === 0) return;
    const lines = failedItems.map((item) => `- [${item.source.toUpperCase()} · ${item.category}] ${item.text}`);
    void submitChatPrompt({
      text: `The following locked verification criteria failed during Test sign-off. Fix the implementation while preserving all other invariants:\n\n${lines.join('\n')}`,
    });
  };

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
          <div style={{ display: 'flex', gap: 6 }}>
            <Tooltip content={isVerifying ? 'Running Checks…' : 'Run All Checks'} placement="below">
              <button
                type="button"
                className="wb-stage-icon-btn"
                disabled={isVerifying}
                aria-label={isVerifying ? 'Running Checks…' : 'Run All Checks'}
                onClick={() => void handleRunChecks()}
              >
                {isVerifying ? (
                  <GlyphLoadingCircle mode="raw" size={15} color="inherit" />
                ) : (
                  <GlyphPlay mode="raw" size={15} color="inherit" />
                )}
              </button>
            </Tooltip>
            <Tooltip content="Proceed to Release" placement="below">
              <button
                type="button"
                className="wb-stage-icon-btn"
                data-tone="primary"
                aria-label="Proceed to Release"
                onClick={() => void setStage('release')}
              >
                <GlyphStageRelease mode="raw" size={16} color="inherit" />
              </button>
            </Tooltip>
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
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ fontWeight: 600 }}>Verification Checklist</span>
              <span className={failedItems.length > 0 ? 'wb-badge wb-badge-danger' : passedCount === checklist.length && checklist.length > 0 ? 'wb-badge wb-badge-ok' : 'wb-badge wb-badge-neutral'}>
                {passedCount} / {checklist.length} passed
              </span>
              {failedItems.length > 0 && (
                <span className="wb-badge wb-badge-danger">{failedItems.length} failed</span>
              )}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <div className="wb-verify-filter-bar" role="tablist" aria-label="Filter verification items">
                <button
                  type="button"
                  role="tab"
                  className="wb-verify-filter-btn"
                  aria-selected={sourceFilter === 'all'}
                  data-active={sourceFilter === 'all' ? 'true' : undefined}
                  onClick={() => setSourceFilter('all')}
                >
                  All ({checklist.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  className="wb-verify-filter-btn"
                  aria-selected={sourceFilter === 'requirements'}
                  data-active={sourceFilter === 'requirements' ? 'true' : undefined}
                  onClick={() => setSourceFilter('requirements')}
                >
                  Req ({reqCount})
                </button>
                <button
                  type="button"
                  role="tab"
                  className="wb-verify-filter-btn"
                  aria-selected={sourceFilter === 'blueprint'}
                  data-active={sourceFilter === 'blueprint' ? 'true' : undefined}
                  onClick={() => setSourceFilter('blueprint')}
                >
                  Blueprint ({bpCount})
                </button>
                {failedItems.length > 0 && (
                  <button
                    type="button"
                    role="tab"
                    className="wb-verify-filter-btn"
                    aria-selected={sourceFilter === 'failed'}
                    data-active={sourceFilter === 'failed' ? 'true' : undefined}
                    onClick={() => setSourceFilter('failed')}
                  >
                    Failed ({failedItems.length})
                  </button>
                )}
              </div>
              {failedItems.length > 0 && (
                <button type="button" className="wb-btn-primary" style={{ height: 28 }} onClick={handleSendFailedCriteriaToAi}>
                  Send Failed to AI
                </button>
              )}
            </div>
          </div>

          <div style={{ fontSize: 11.5, color: 'var(--color-text-secondary)' }}>
            Synced live from locked invariants in Requirements and Build Blueprint. Sign-off status is saved in Onlook without modifying repository files.
          </div>

          {visibleChecklist.length === 0 ? (
            <div style={{ color: 'var(--color-text-secondary)', padding: '6px 0' }}>
              {checklist.length === 0
                ? 'Lock invariants in Requirements or Build Blueprint to populate verification criteria automatically.'
                : 'No verification items match the active filter.'}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {visibleChecklist.map((item) => (
                <div key={item.id} className="wb-verify-row" data-status={item.status}>
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, minWidth: 0, flex: '1 1 auto' }}>
                    <span className="wb-verify-meta">
                      <span className="wb-verify-source" data-source={item.source}>
                        {item.source === 'requirements' ? 'Req' : item.source === 'blueprint' ? 'Blueprint' : 'Manual'}
                      </span>
                      <span className="wb-badge wb-badge-neutral" style={{ fontSize: 10, padding: '1px 5px' }}>
                        {item.category}
                      </span>
                    </span>
                    <span style={{ lineHeight: 1.45, color: 'var(--color-text-primary)', wordBreak: 'break-word' }}>
                      {item.text}
                    </span>
                  </div>
                  <select
                    className="wb-select"
                    aria-label={`Verification status for ${item.category}`}
                    style={{ width: 104, height: 28, flexShrink: 0 }}
                    value={item.status}
                    onChange={(e) => handleStatusChange(item, e.target.value as AcceptanceCriterion['status'])}
                  >
                    <option value="pending">Pending</option>
                    <option value="passed">Passed</option>
                    <option value="failed">Failed</option>
                  </select>
                </div>
              ))}
            </div>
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
      {stage === 'demand' && <LivingSpecStudio />}
      {stage === 'develop' && <DevelopStageView />}
      {stage === 'preview' && <PreviewStageView />}
      {stage === 'test' && <TestStageView />}
      {stage === 'release' && <ReleaseStageView />}
    </div>
  );
}
