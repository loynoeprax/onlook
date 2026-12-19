import { Tooltip } from '@astryxdesign/core/Tooltip';
import type { WebviewTag } from 'electron';
import { useEffect, useRef, useState } from 'react';
import type { WorkbenchStage } from '@studio/events';
import {
  GlyphBranch,
  GlyphFolder,
  GlyphPlus,
  GlyphReload,
  GlyphSnapshot,
  GlyphStageBuild,
  GlyphStageDesign,
  GlyphStagePreview,
  GlyphStageTest,
  GlyphUndo,
} from '../icons/glyphs.js';
import { OnlookMark } from '../icons/OnlookMark.js';
import { studio } from '../bridge.js';
import { CodePanelSurface } from '../code/CodePanelSurface.js';
import { useCodeStore } from '../code/store.js';
import { projectRunUrls, reportProjectRunIntent } from '../project-setup/runControl.js';
import {
  askProjectSetup,
  selectProjectSetupSnapshot,
  useProjectSetupStore,
} from '../project-setup/store.js';
import { useCanvasStore } from '../canvas/store.js';
import { useServerStore } from '../server/store.js';
import { useWorkspaceStore } from '../workspace/store.js';
import { LivingSpecStudio } from './LivingSpecStudio.js';
import { BuildProductionCockpit } from './BuildProductionCockpit.js';
import { BuildBlueprintStudio } from './BuildBlueprintStudio.js';
import { TestWorkbenchStudio } from './TestWorkbenchStudio.js';
import { ReleaseWorkbenchStudio } from './ReleaseWorkbenchStudio.js';
import { RailActivityGlyph, RailBlueprintGlyph } from './RailGlyphs.js';
import { useProductionStore } from './productionStore.js';
import { useWorkbenchStore } from './store.js';
import './workbench.css';

function isWebviewAttached(el: WebviewTag): boolean {
  try {
    el.getWebContentsId();
    return true;
  } catch {
    return false;
  }
}

function isExternalHttpsUrl(candidate: string): boolean {
  if (!candidate) return false;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host !== 'localhost' && host !== '127.0.0.1' && host !== '::1' && host !== '[::1]';
  } catch {
    return false;
  }
}

function resolveEffectivePreviewUrl(basePreviewUrl: string, appliedRoute: string): string {
  if (!basePreviewUrl) return '';
  try {
    const parsed = new URL(basePreviewUrl);
    const cleanRoute = appliedRoute.trim() || '/';
    if (/^https?:\/\//i.test(cleanRoute)) return cleanRoute;
    return `${parsed.origin}${cleanRoute.startsWith('/') ? cleanRoute : `/${cleanRoute}`}`;
  } catch {
    return basePreviewUrl;
  }
}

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
  const profile = useWorkbenchStore((s) => s.profile);
  const diffReport = useWorkbenchStore((s) => s.diffReport);
  const checkpoints = useWorkbenchStore((s) => s.checkpoints);
  const refreshDiff = useWorkbenchStore((s) => s.refreshDiff);
  const createCheckpoint = useWorkbenchStore((s) => s.createCheckpoint);
  const revertCheckpoint = useWorkbenchStore((s) => s.revertCheckpoint);
  const setStage = useWorkbenchStore((s) => s.setStage);
  const prodWorkspacePath = useProductionStore((s) => s.workspacePath);
  const prodStreaming = useProductionStore((s) => s.isStreaming);
  const isProducing = Boolean(profile?.workspacePath) && prodWorkspacePath === profile?.workspacePath && prodStreaming;
  const buildView = useWorkbenchStore((s) => s.buildView);
  const setBuildView = useWorkbenchStore((s) => s.setBuildView);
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

function PreviewWebview({
  url,
  reloadNonce,
  navNonce,
  style,
}: {
  url: string;
  reloadNonce: number;
  navNonce: number;
  style: React.CSSProperties;
}): React.JSX.Element {
  const webviewRef = useRef<WebviewTag | null>(null);
  const readyRef = useRef(false);
  const loadedUrlRef = useRef('');
  const latestUrlRef = useRef(url);
  const lastNavNonceRef = useRef(navNonce);

  useEffect(() => {
    latestUrlRef.current = url;
  }, [url]);

  useEffect(() => {
    const el = webviewRef.current;
    if (!el) return;
    readyRef.current = false;
    loadedUrlRef.current = '';
    const navigateOnceReady = () => {
      if (readyRef.current) return;
      readyRef.current = true;
      const target = latestUrlRef.current;
      if (target && loadedUrlRef.current !== target) {
        loadedUrlRef.current = target;
        void el.loadURL(target).catch(() => {});
      }
    };
    el.addEventListener('dom-ready', navigateOnceReady);
    if (isWebviewAttached(el)) {
      navigateOnceReady();
    }
    return () => {
      el.removeEventListener('dom-ready', navigateOnceReady);
    };
  }, [reloadNonce]);

  useEffect(() => {
    const el = webviewRef.current;
    const forceNavigate = lastNavNonceRef.current !== navNonce;
    lastNavNonceRef.current = navNonce;
    if (!el || !readyRef.current || !url) return;
    if (forceNavigate || loadedUrlRef.current !== url) {
      loadedUrlRef.current = url;
      void el.loadURL(url).catch(() => {});
    }
  }, [url, navNonce]);

  return (
    <webview
      key={`preview-${String(reloadNonce)}`}
      ref={webviewRef}
      src="about:blank"
      partition="persist:studio-frames"
      style={style}
    />
  );
}

function PreviewStageView(): React.JSX.Element {
  const doc = useCanvasStore((s) => s.doc);
  const servers = useServerStore((s) => s.entries);
  const profile = useWorkbenchStore((s) => s.profile);
  const setStage = useWorkbenchStore((s) => s.setStage);
  const setupSnapshot = useProjectSetupStore(selectProjectSetupSnapshot);

  const frameUrls = Object.values(doc?.nodes ?? {})
    .filter((node) => node.kind === 'browser' && typeof node.content.homeUrl === 'string' && node.content.homeUrl.length > 0)
    .map((node) => (node.kind === 'browser' ? node.content.homeUrl : ''));
  const externalFrameUrl = frameUrls.find(isExternalHttpsUrl);
  const serverUrls = servers.flatMap((entry) =>
    entry.ports
      .filter((p) => p.measured === 'live' && p.port > 0)
      .map((p) => p.origin || `http://127.0.0.1:${String(p.port)}`),
  );
  const basePreviewUrl = serverUrls[0] ?? externalFrameUrl ?? '';

  const [routeInput, setRouteInput] = useState('/');
  const [appliedRoute, setAppliedRoute] = useState('/');
  const [reloadNonce, setReloadNonce] = useState(0);
  const [navNonce, setNavNonce] = useState(0);

  const effectiveUrl = resolveEffectivePreviewUrl(basePreviewUrl, appliedRoute);

  const handleApplyRoute = (): void => {
    setAppliedRoute(routeInput);
    setNavNonce((n) => n + 1);
  };

  const handleStartDevServer = (): void => {
    const hasSavedSetup = setupSnapshot?.saved != null;
    const hasDevCommand = Boolean(profile?.devCommand.trim());
    const hasStarterEntry = servers.some((entry) => entry.ownership === 'studio-started');
    if (hasSavedSetup || hasDevCommand) {
      studio().serverIntent({ press: 'start' });
    } else if (hasStarterEntry) {
      reportProjectRunIntent(false, false, servers, projectRunUrls(servers));
    } else {
      void askProjectSetup();
    }
  };

  return (
    <div className="wb-stage-scroll">
      <div style={{ maxWidth: 1240, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontSize: 16, fontWeight: 650 }}>Live Preview</div>
            <div style={{ color: 'var(--color-text-secondary)', marginTop: 2 }}>
              Compare desktop (1440×900) and mobile (390×844) viewports live.
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            {basePreviewUrl && (
              <>
                <input
                  className="wb-input wb-mono"
                  aria-label="Preview route path"
                  style={{ width: 180, height: 30, fontSize: 11.5 }}
                  value={routeInput}
                  placeholder="/route"
                  onChange={(e) => setRouteInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleApplyRoute();
                  }}
                />
                <button
                  type="button"
                  className="wb-btn-secondary"
                  style={{ height: 30 }}
                  onClick={handleApplyRoute}
                >
                  Go
                </button>
                <Tooltip content="Reload Preview Frames" placement="below">
                  <button
                    type="button"
                    className="wb-stage-icon-btn"
                    aria-label="Reload Preview Frames"
                    onClick={() => setReloadNonce((n) => n + 1)}
                  >
                    <GlyphReload mode="raw" size={15} color="inherit" />
                  </button>
                </Tooltip>
              </>
            )}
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

        {!effectiveUrl ? (
          <div className="wb-card" style={{ alignItems: 'center', padding: 36, textAlign: 'center', gap: 12 }}>
            <div style={{ fontWeight: 600 }}>No Local Preview Server Running</div>
            <div style={{ color: 'var(--color-text-secondary)' }}>
              Start the project dev server directly below, or switch to the Design canvas.
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="wb-btn-primary"
                onClick={handleStartDevServer}
              >
                Start Dev Server
              </button>
              <button
                type="button"
                className="wb-btn-secondary"
                onClick={() => void setStage('design')}
              >
                Open Design Canvas
              </button>
            </div>
          </div>
        ) : (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 18, alignItems: 'flex-start' }}>
            <div className="wb-card" style={{ flex: '1 1 640px', minWidth: 320, padding: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontWeight: 600 }}>Desktop Viewport (1440×900)</span>
                <span className="wb-mono" style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>
                  {effectiveUrl}
                </span>
              </div>
              <div
                style={{
                  position: 'relative',
                  width: '100%',
                  height: 540,
                  overflow: 'hidden',
                  border: '1px solid var(--color-border, #e4e4e7)',
                  borderRadius: 8,
                  background: '#ffffff',
                }}
              >
                <PreviewWebview
                  url={effectiveUrl}
                  reloadNonce={reloadNonce}
                  navNonce={navNonce}
                  style={{
                    position: 'absolute',
                    inset: 0,
                    width: '100%',
                    height: '100%',
                    border: 'none',
                    background: '#ffffff',
                  }}
                />
              </div>
            </div>

            <div className="wb-card" style={{ width: 344, flex: '0 0 auto', padding: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontWeight: 600 }}>Mobile Viewport (390×844)</span>
                <span className="wb-badge wb-badge-info">390×844 (82%)</span>
              </div>
              <div
                style={{
                  position: 'relative',
                  width: 320,
                  height: 692,
                  overflow: 'hidden',
                  borderRadius: 12,
                  border: '1px solid var(--color-border, #e4e4e7)',
                  background: '#ffffff',
                }}
              >
                <PreviewWebview
                  url={effectiveUrl}
                  reloadNonce={reloadNonce}
                  navNonce={navNonce}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: 390,
                    height: 844,
                    transform: 'scale(0.82)',
                    transformOrigin: 'top left',
                    border: 'none',
                    background: '#ffffff',
                  }}
                />
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function TestStageView(): React.JSX.Element {
  return <TestWorkbenchStudio diffBanner={<DiffGuardBanner />} />;
}

function ReleaseStageView(): React.JSX.Element {
  return <ReleaseWorkbenchStudio diffBanner={<DiffGuardBanner />} />;
}

export function EmptyWorkbenchHero(): React.JSX.Element {
  const openImportModal = useWorkbenchStore((s) => s.openImportModal);

  return (
    <div
      className="wb-stage-surface"
      data-testid="empty-workbench-hero"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 28,
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 560,
          display: 'flex',
          flexDirection: 'column',
          gap: 18,
        }}
      >
        <div>
          <OnlookMark width={44} height={44} aria-hidden="true" style={{ marginBottom: 6 }} />
          <div style={{ fontSize: 18, fontWeight: 650, letterSpacing: '-0.015em' }}>
            SeaOtter Workbench
          </div>
          <div style={{ color: 'var(--color-text-secondary)', marginTop: 4, lineHeight: 1.5 }}>
            Align living specs, design interactively, verify tests, and ship directly on your Git repository.
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(168px, 1fr))', gap: 10 }}>
          <button
            type="button"
            className="wb-card"
            data-testid="empty-wb-new-github"
            onClick={() => openImportModal('new-github')}
            style={{
              textAlign: 'left',
              cursor: 'pointer',
              padding: 14,
              gap: 8,
              alignItems: 'flex-start',
            }}
          >
            <span className="wb-stage-icon-btn" data-tone="primary" aria-hidden="true" style={{ pointerEvents: 'none' }}>
              <GlyphPlus mode="raw" size={15} color="inherit" />
            </span>
            <div style={{ fontWeight: 600 }}>New GitHub Repository</div>
            <div style={{ fontSize: 11.5, color: 'var(--color-text-secondary)', lineHeight: 1.45 }}>
              Create a repository via GitHub CLI and open directly on main.
            </div>
          </button>

          <button
            type="button"
            className="wb-card"
            data-testid="empty-wb-open-local"
            onClick={() => openImportModal('local')}
            style={{
              textAlign: 'left',
              cursor: 'pointer',
              padding: 14,
              gap: 8,
              alignItems: 'flex-start',
            }}
          >
            <span className="wb-stage-icon-btn" aria-hidden="true" style={{ pointerEvents: 'none' }}>
              <GlyphFolder mode="raw" size={15} color="inherit" />
            </span>
            <div style={{ fontWeight: 600 }}>Open Local Folder</div>
            <div style={{ fontSize: 11.5, color: 'var(--color-text-secondary)', lineHeight: 1.45 }}>
              Mount an existing local codebase in-place with Diff Guard protection.
            </div>
          </button>

          <button
            type="button"
            className="wb-card"
            data-testid="empty-wb-clone-git"
            onClick={() => openImportModal('git-url')}
            style={{
              textAlign: 'left',
              cursor: 'pointer',
              padding: 14,
              gap: 8,
              alignItems: 'flex-start',
            }}
          >
            <span className="wb-stage-icon-btn" aria-hidden="true" style={{ pointerEvents: 'none' }}>
              <GlyphBranch mode="raw" size={15} color="inherit" />
            </span>
            <div style={{ fontWeight: 600 }}>Clone Remote Git</div>
            <div style={{ fontSize: 11.5, color: 'var(--color-text-secondary)', lineHeight: 1.45 }}>
              Clone an HTTPS or SSH repository and bind its default branch.
            </div>
          </button>
        </div>

        <div style={{ fontSize: 11.5, color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
          Select your AI engine (<span className="wb-mono">Antigravity</span>, <span className="wb-mono">Codex</span>, or <span className="wb-mono">Claude</span>) from the bottom-left composer icon, or run <span className="wb-mono">/new-repo my-app</span> in Project Chat.
        </div>
      </div>
    </div>
  );
}

export function WorkbenchStageOverlay({ stage }: { stage: WorkbenchStage }): React.JSX.Element | null {
  const wsPath = useWorkspaceStore((s) => s.workspace?.workspacePath);
  const profile = useWorkbenchStore((s) => s.profile);

  if (stage === 'design') return null;

  const workspacePath = wsPath ?? profile?.workspacePath ?? '';
  const activeTaskId = profile?.activeTaskId ?? profile?.tasks?.[0]?.id ?? 'task-default';
  const taskKey = `${workspacePath}:${activeTaskId}`;

  return (
    <div className="wb-stage-surface" data-testid={`workbench-stage-${stage}`}>
      {stage === 'demand' && <LivingSpecStudio key={taskKey} />}
      {stage === 'develop' && <DevelopStageView key={taskKey} />}
      {stage === 'preview' && <PreviewStageView key={workspacePath} />}
      {stage === 'test' && <TestStageView key={taskKey} />}
      {stage === 'release' && <ReleaseStageView key={workspacePath} />}
    </div>
  );
}
