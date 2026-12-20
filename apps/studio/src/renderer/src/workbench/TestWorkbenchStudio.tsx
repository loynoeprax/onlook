import { Tooltip } from '@astryxdesign/core/Tooltip';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AcceptanceCriterion,
  DiffGuardReport,
  DiscoveredTestCase,
  DiscoveredTestFile,
  LivingSpec,
  TestDiscoveryResult,
  TestStreamEvent,
} from '@studio/events';
import {
  GlyphChevronDown,
  GlyphCode,
  GlyphFrame,
  GlyphLoadingCircle,
  GlyphPlay,
  GlyphReload,
  GlyphSparkles,
  GlyphStageDesign,
  GlyphStagePreview,
  GlyphStageRelease,
  GlyphStopCircle,
  GlyphTable,
} from '../icons/glyphs.js';
import { useCodeStore } from '../code/store.js';
import { useCanvasStore } from '../canvas/store.js';
import { useServerStore } from '../server/store.js';
import {
  askProjectSetup,
  selectProjectSetupSnapshot,
  useProjectSetupStore,
} from '../project-setup/store.js';
import { resolveImage } from '../chat/imageCache.js';
import { studio } from '../bridge.js';
import { RailActivityGlyph, RailSlidersGlyph } from './RailGlyphs.js';
import { useProductionStore } from './productionStore.js';
import {
  applyVerificationStatusUpdate,
  deriveSpecCriteria,
  mergeVerificationChecklist,
  withBlueprintDefaults,
  type MergedVerificationItem,
} from './specCriteria.js';
import {
  computeCriteriaCoverage,
  deriveAiVerificationSteps,
  didTestSuiteExecuteAndPass,
  type AiVerificationStep,
} from './testTrace.js';
import { useWorkbenchStore } from './store.js';
import './workbench.css';

type TestLens = 'cases' | 'live' | 'env';

const STALE_SCAFFOLD_VERIFY = new Set([
  '',
  'node --check server.mjs',
  'node --check index.mjs',
  'node --check index.js',
]);

function dispatchTestWorkbenchPrompt(prompt: string): void {
  window.dispatchEvent(
    new CustomEvent('seaotter:send-chat-prompt', {
      detail: { prompt },
    }),
  );
}

function computeDiffSignature(diffReport: DiffGuardReport | null): string {
  const files = diffReport?.files ?? [];
  const totalChanged = files.length;
  const totalAdded = files.reduce((sum, f) => sum + f.added, 0);
  const totalDeleted = files.reduce((sum, f) => sum + f.deleted, 0);
  return `${diffReport?.branch ?? 'HEAD'}:${String(totalChanged)}:${String(totalAdded)}:${String(totalDeleted)}:${files.map((f) => `${f.path}:${String(f.added)}:${String(f.deleted)}`).join(',')}`;
}

interface StreamCaseRow {
  title: string;
  status: 'passed' | 'failed' | 'skipped';
  durationMs?: number;
  filePath?: string;
}

type TestRunOutcome =
  | { ok: true; result: Awaited<ReturnType<ReturnType<typeof studio>['workbenchRunTest']>> }
  | { ok: false; error: string };

async function safeFetchTestSpec(
  workspacePath: string,
  taskId: string,
  taskTitle: string,
): Promise<LivingSpec | null> {
  try {
    const currentProfile = useWorkbenchStore.getState().profile;
    const summaryHint =
      currentProfile?.workspacePath === workspacePath ? currentProfile.requirementSummary : undefined;
    return await studio().workbenchGetSpec({
      workspacePath,
      taskId,
      taskTitle,
      createIfMissing: false,
      ...(summaryHint ? { summaryHint } : {}),
    });
  } catch {
    return null;
  }
}

async function safeDiscoverWorkspaceTests(workspacePath: string): Promise<TestDiscoveryResult | null> {
  try {
    return await studio().workbenchDiscoverTests({ workspacePath });
  } catch {
    return null;
  }
}

async function safeRunWorkspaceTest(
  workspacePath: string,
  command?: string,
  filePath?: string,
): Promise<TestRunOutcome> {
  try {
    const result = await studio().workbenchRunTest({
      workspacePath,
      ...(command ? { command } : {}),
      ...(filePath ? { filePath } : {}),
    });
    return { ok: true, result };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Test run failed' };
  }
}

async function safeStopWorkspaceTest(
  workspacePath: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await studio().workbenchStopTest({ workspacePath });
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Failed to stop running test' };
  }
}

function ImageThumb({
  imageId,
  alt,
  onOpen,
}: {
  imageId: string;
  alt: string;
  onOpen: (url: string) => void;
}): React.JSX.Element {
  const [url, setUrl] = useState<string | null>(() => resolveImage.peek({ id: imageId }) ?? null);

  useEffect(() => {
    let active = true;
    const release = resolveImage.retain({ id: imageId });
    void resolveImage({ id: imageId }).then((resolved) => {
      if (active) setUrl(resolved);
    });
    return () => {
      active = false;
      release();
    };
  }, [imageId]);

  if (!url) {
    return (
      <div className="wb-test-thumb-placeholder">
        <span>Loading capture…</span>
      </div>
    );
  }
  return (
    <button
      type="button"
      className="wb-test-thumb-btn"
      onClick={() => onOpen(url)}
      aria-label={`Preview ${alt}`}
    >
      <img src={url} alt={alt} className="wb-test-thumb-img" />
    </button>
  );
}

export function TestWorkbenchStudio({
  diffBanner,
}: {
  diffBanner?: React.ReactNode;
}): React.JSX.Element {
  const profile = useWorkbenchStore((s) => s.profile);
  const diffReport = useWorkbenchStore((s) => s.diffReport);
  const saveProfile = useWorkbenchStore((s) => s.saveProfile);
  const refreshDiff = useWorkbenchStore((s) => s.refreshDiff);
  const setStage = useWorkbenchStore((s) => s.setStage);
  const setBuildView = useWorkbenchStore((s) => s.setBuildView);

  const prodWorkspacePath = useProductionStore((s) => s.workspacePath);
  const rawToolCalls = useProductionStore((s) => s.toolCalls);
  const servers = useServerStore((s) => s.entries);
  const setupSnapshot = useProjectSetupStore(selectProjectSetupSnapshot);
  const canvasDoc = useCanvasStore((s) => s.doc);

  const activeTask = profile?.tasks?.find((item) => item.id === profile.activeTaskId) ?? profile?.tasks?.[0];
  const workspacePath = profile?.workspacePath ?? '';
  const taskId = activeTask?.id ?? 'task-default';
  const taskTitle = activeTask?.title ?? 'Main Task';
  const scopeKey = `${workspacePath}::${taskId}`;
  const savedCriteria = profile?.acceptanceCriteria ?? [];
  const toolCalls = useMemo(
    () => (workspacePath && prodWorkspacePath === workspacePath ? rawToolCalls : []),
    [workspacePath, prodWorkspacePath, rawToolCalls],
  );

  const [lens, setLens] = useState<TestLens>('cases');
  const [spec, setSpec] = useState<LivingSpec | null>(null);
  const [discovery, setDiscovery] = useState<TestDiscoveryResult | null>(null);
  const [discovering, setDiscovering] = useState(false);
  const [collapsedFiles, setCollapsedFiles] = useState<Record<string, boolean>>({});
  const [sourceFilter, setSourceFilter] = useState<'all' | 'requirements' | 'blueprint' | 'failed'>('all');
  const [verifyDraft, setVerifyDraft] = useState(profile?.verifyCommand ?? '');

  // Streaming run state
  const [isRunning, setIsRunning] = useState(false);
  const [activeCommand, setActiveCommand] = useState('');
  const [streamLog, setStreamLog] = useState('');
  const [streamCases, setStreamCases] = useState<StreamCaseRow[]>([]);
  const [lastRun, setLastRun] = useState<{
    ok: boolean;
    command: string;
    exitCode: number;
    durationMs: number;
  } | null>(null);
  const [fileResults, setFileResults] = useState<Record<string, 'passed' | 'failed'>>({});
  const [expandedSteps, setExpandedSteps] = useState<Record<string, boolean>>({});
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const logRef = useRef<HTMLPreElement | null>(null);
  const currentScopeRef = useRef(scopeKey);
  const activeCommandRef = useRef(activeCommand);

  useEffect(() => {
    currentScopeRef.current = scopeKey;
    return () => {
      currentScopeRef.current = '';
    };
  }, [scopeKey]);

  useEffect(() => {
    activeCommandRef.current = activeCommand;
  }, [activeCommand]);

  const loadSpec = useCallback(async () => {
    if (!workspacePath) {
      setSpec(null);
      return;
    }
    const expectedScope = scopeKey;
    const loaded = await safeFetchTestSpec(workspacePath, taskId, taskTitle);
    if (loaded && currentScopeRef.current === expectedScope) {
      setSpec(withBlueprintDefaults(loaded));
    }
  }, [workspacePath, taskId, taskTitle, scopeKey]);

  const loadDiscovery = useCallback(async () => {
    if (!workspacePath) {
      setDiscovery(null);
      return;
    }
    const expectedScope = scopeKey;
    setDiscovering(true);
    const res = await safeDiscoverWorkspaceTests(workspacePath);
    if (currentScopeRef.current !== expectedScope) return;
    setDiscovering(false);
    if (!res) return;
    setDiscovery(res);
    const suggested = res.suggestedCommand.trim();
    const currentProfile = useWorkbenchStore.getState().profile;
    const currentSavedVerify = (currentProfile?.verifyCommand ?? '').trim();
    if (
      currentProfile?.workspacePath === workspacePath &&
      suggested &&
      suggested !== currentSavedVerify &&
      STALE_SCAFFOLD_VERIFY.has(currentSavedVerify)
    ) {
      setVerifyDraft(suggested);
      void saveProfile({ verifyCommand: suggested });
    }
  }, [workspacePath, scopeKey, saveProfile]);

  useEffect(() => {
    setVerifyDraft(profile?.verifyCommand ?? '');
  }, [profile?.workspacePath, profile?.verifyCommand]);

  useEffect(() => {
    void loadSpec();
    void loadDiscovery();
  }, [loadSpec, loadDiscovery]);

  useEffect(() => {
    if (!workspacePath) return;
    const offCode = studio().onCodeWritten(() => {
      void loadSpec();
      void loadDiscovery();
    });
    const offSpec = studio().onSpecChanged((ev) => {
      if (ev.workspacePath === workspacePath && (!ev.taskId || ev.taskId === taskId)) {
        void loadSpec();
      }
    });
    const offStream = studio().onTestStream((ev: TestStreamEvent) => {
      if (ev.workspacePath !== workspacePath) return;
      if (ev.kind === 'start') {
        const cmd = ev.command ?? '';
        activeCommandRef.current = cmd;
        setIsRunning(true);
        setActiveCommand(cmd);
        setStreamLog('');
        setStreamCases([]);
      } else if (ev.kind === 'chunk' && ev.chunk) {
        const chunkText = ev.chunk;
        setStreamLog((prev) => {
          const next = prev + chunkText;
          return next.length > 64_000 ? next.slice(-64_000) : next;
        });
      } else if (ev.kind === 'case' && ev.caseResult) {
        const caseRow: StreamCaseRow = {
          title: ev.caseResult.title,
          status: ev.caseResult.status,
          ...(ev.caseResult.durationMs !== undefined ? { durationMs: ev.caseResult.durationMs } : {}),
          ...(ev.filePath ? { filePath: ev.filePath } : {}),
        };
        setStreamCases((prev) => [...prev, caseRow]);
      } else if (ev.kind === 'done') {
        setIsRunning(false);
        const ok = ev.ok === true;
        setLastRun({
          ok,
          command: ev.command ?? activeCommandRef.current,
          exitCode: ev.exitCode ?? (ok ? 0 : 1),
          durationMs: ev.durationMs ?? 0,
        });
        const completedFile = ev.filePath;
        if (completedFile) {
          setFileResults((prev) => ({ ...prev, [completedFile]: ok ? 'passed' : 'failed' }));
        }
      }
    });
    return () => {
      offCode();
      offSpec();
      offStream();
    };
  }, [workspacePath, taskId, loadSpec, loadDiscovery]);

  useEffect(() => {
    if (isRunning && logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
  }, [streamLog, isRunning]);

  const checklist = useMemo(
    () => mergeVerificationChecklist(spec ? deriveSpecCriteria(spec) : [], savedCriteria),
    [spec, savedCriteria],
  );
  const currentDiffSignature = useMemo(() => computeDiffSignature(diffReport), [diffReport]);
  const testFiles = discovery?.files ?? [];
  const effectiveVerifyCommand = (verifyDraft.trim() || discovery?.suggestedCommand || '').trim();
  const coverage = useMemo(() => computeCriteriaCoverage(checklist, testFiles), [checklist, testFiles]);
  const aiSteps = useMemo(() => deriveAiVerificationSteps(toolCalls), [toolCalls]);
  const browserFrames = useMemo(
    () =>
      Object.values(canvasDoc?.nodes ?? {}).filter(
        (node): node is Extract<typeof node, { kind: 'browser' }> => node.kind === 'browser',
      ),
    [canvasDoc],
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

  const handleRunCommand = async (command?: string, filePath?: string, switchToLive = true): Promise<void> => {
    if (!workspacePath) return;
    const expectedScope = scopeKey;
    if (switchToLive) setLens('live');
    setIsRunning(true);
    setStreamLog('');
    setStreamCases([]);
    const trimmed = command?.trim();
    if (!filePath && profile?.workspacePath === workspacePath && trimmed && trimmed !== profile.verifyCommand) {
      await saveProfile({ verifyCommand: trimmed });
      if (currentScopeRef.current !== expectedScope) return;
    }
    void refreshDiff(workspacePath);
    const outcome = await safeRunWorkspaceTest(workspacePath, trimmed, filePath);
    if (currentScopeRef.current !== expectedScope) return;
    setIsRunning(false);
    if (!outcome.ok) {
      setStreamLog((prev) => prev || outcome.error);
      setLastRun({
        ok: false,
        command: trimmed || filePath || '',
        exitCode: 1,
        durationMs: 0,
      });
      return;
    }
    const { result } = outcome;
    setLastRun({
      ok: result.ok,
      command: result.command,
      exitCode: result.exitCode,
      durationMs: result.durationMs,
    });
    setStreamLog((prev) => (prev.trim() ? prev : result.output));
    if (filePath) {
      setFileResults((prev) => ({ ...prev, [filePath]: result.ok ? 'passed' : 'failed' }));
    } else if (result.ok && testFiles.length > 0 && didTestSuiteExecuteAndPass(result.output)) {
      // Full suite actually executed passing tests: auto-mark covered criteria as passed.
      const latestSig = computeDiffSignature(useWorkbenchStore.getState().diffReport);
      const latestCriteria = useWorkbenchStore.getState().profile?.acceptanceCriteria ?? savedCriteria;
      let nextCriteria = latestCriteria;
      let changed = false;
      for (const item of checklist) {
        const isCovered = (coverage.byCriterionId[item.id]?.length ?? 0) > 0;
        if (isCovered && (item.status !== 'passed' || item.verifiedAtSha !== latestSig)) {
          nextCriteria = applyVerificationStatusUpdate(nextCriteria, item, 'passed', latestSig);
          changed = true;
        }
      }
      if (changed) {
        void saveProfile({ acceptanceCriteria: nextCriteria });
      }
    }
  };

  const handlePlayAllTests = (): void => {
    setLens('live');
    if (testFiles.length === 0) {
      if (effectiveVerifyCommand.length > 0) {
        void handleRunCommand(effectiveVerifyCommand, undefined, true);
      } else {
        setLastRun(null);
        setStreamCases([]);
        setStreamLog('No automated test files (*.test.* / *.spec.*) detected in this project yet.');
      }
      return;
    }
    void handleRunCommand(effectiveVerifyCommand || undefined, undefined, true);
  };

  const handleGenerateTestsWithAi = (): void => {
    const criteriaLines = checklist.map(
      (u) => `- [${u.id}] (${u.source.toUpperCase()} · ${u.category}) ${u.text}`,
    );
    dispatchTestWorkbenchPrompt(
      [
        `Inspect the files in this project and generate real automated test files covering the application's core behavior${discovery?.detectedRunner && discovery.detectedRunner !== 'unknown' ? ` using ${discovery.detectedRunner}` : ''}.`,
        criteriaLines.length > 0
          ? `Tag each test case with \`@spec <id>\` where applicable so coverage links cleanly:\n${criteriaLines.join('\n')}`
          : 'Run the generated test suite afterwards to verify all cases pass.',
      ].join('\n\n'),
    );
  };

  const handleStopRun = async (): Promise<void> => {
    if (!workspacePath) return;
    const expectedScope = scopeKey;
    const res = await safeStopWorkspaceTest(workspacePath);
    if (currentScopeRef.current !== expectedScope) return;
    setIsRunning(false);
    if (!res.ok) {
      setStreamLog((prev) => (prev ? `${prev}\n${res.error}` : res.error));
    }
  };

  const handleOpenCode = (filePath: string, line = 1): void => {
    void useCodeStore.getState().open(filePath, line);
    setBuildView('code');
    void setStage('develop');
  };

  const handleFlagCase = (tc: DiscoveredTestCase): void => {
    dispatchTestWorkbenchPrompt(
      `Review test case \`${tc.filePath}:${tc.line}\` ("${tc.title}"). Verify it enforces real assertions rather than mocks or weak checks, and strengthen it if needed.`,
    );
  };

  const handleGenerateMissingTests = (): void => {
    const uncovered = checklist.filter((item) => coverage.uncoveredIds.includes(item.id));
    if (uncovered.length === 0) return;
    const lines = uncovered.map((u) => `- [${u.id}] (${u.source.toUpperCase()} · ${u.category}) ${u.text}`);
    dispatchTestWorkbenchPrompt(
      `Add focused automated test cases (tagged with \`@spec <id>\` in the test title) covering the following uncovered invariants using the repository's test runner (${discovery?.detectedRunner ?? 'node-script'}):\n\n${lines.join('\n')}`,
    );
  };

  const handleSendFailureToAi = (): void => {
    if (!lastRun || lastRun.ok) return;
    dispatchTestWorkbenchPrompt(
      `Test command \`${lastRun.command}\` failed (exit code ${lastRun.exitCode}). Diagnose and fix the underlying errors while preserving existing invariants:\n\n\`\`\`\n${streamLog.slice(-2400)}\n\`\`\``,
    );
  };

  const handleSendStepFailureToAi = (step: AiVerificationStep): void => {
    dispatchTestWorkbenchPrompt(
      `AI verification step "${step.title}" (${step.toolName}) reported a failure. Investigate and resolve:\n\n${step.errorMessage ?? step.output?.slice(0, 1800) ?? 'No detail captured.'}`,
    );
  };

  const handleSendFailedCriteriaToAi = (): void => {
    if (failedItems.length === 0) return;
    const lines = failedItems.map((item) => `- [${item.source.toUpperCase()} · ${item.category}] ${item.text}`);
    dispatchTestWorkbenchPrompt(
      `The following locked verification criteria failed during Test sign-off. Fix the implementation while preserving all other invariants:\n\n${lines.join('\n')}`,
    );
  };

  const handleStatusChange = (item: MergedVerificationItem, nextStatus: AcceptanceCriterion['status']): void => {
    void saveProfile({
      acceptanceCriteria: applyVerificationStatusUpdate(
        savedCriteria,
        item,
        nextStatus,
        nextStatus === 'passed' ? currentDiffSignature : undefined,
      ),
    });
  };

  const handleSignOffManualItems = (): void => {
    let nextCriteria = savedCriteria;
    let changed = false;
    for (const item of checklist) {
      if (item.status === 'pending') {
        nextCriteria = applyVerificationStatusUpdate(nextCriteria, item, 'passed', currentDiffSignature);
        changed = true;
      }
    }
    if (changed) {
      void saveProfile({ acceptanceCriteria: nextCriteria });
    }
  };

  const liveServerCount = servers.filter((s) => s.status === 'running' || s.ports.some((p) => p.measured === 'live')).length;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      {/* Header matching Build workbench monochrome bar */}
      <div className="wb-test-topbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <span style={{ fontWeight: 650, fontSize: 13 }}>Test</span>
          {isRunning ? (
            <span className="wb-badge wb-badge-info" style={{ gap: 6 }}>
              <span className="wb-breathe-dot" style={{ width: 5.5, height: 5.5 }} aria-hidden="true" />
              <span>Running…</span>
            </span>
          ) : lastRun ? (
            <span className={lastRun.ok ? 'wb-badge wb-badge-ok' : 'wb-badge wb-badge-danger'}>
              {lastRun.ok ? `Passed (${lastRun.durationMs}ms)` : `Failed (exit ${lastRun.exitCode})`}
            </span>
          ) : (
            <span className="wb-badge wb-badge-neutral">
              {discovery?.totalCases ?? 0} cases · {coverage.coveredCount}/{checklist.length} covered
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
          <div className="wb-build-seg" role="tablist" aria-label="Test view">
            <Tooltip content="Cases — Discovered AI Tests & Spec Coverage" placement="below">
              <button
                type="button"
                role="tab"
                className="wb-build-seg-btn"
                aria-selected={lens === 'cases'}
                aria-label="Cases"
                data-active={lens === 'cases' ? 'true' : undefined}
                data-testid="test-view-cases"
                onClick={() => setLens('cases')}
              >
                <GlyphTable mode="raw" size={14} color="inherit" />
              </button>
            </Tooltip>
            <Tooltip content="Live Run — Streaming Output, AI Trace & Captures" placement="below">
              <button
                type="button"
                role="tab"
                className="wb-build-seg-btn"
                aria-selected={lens === 'live'}
                aria-label="Live Run"
                data-active={lens === 'live' ? 'true' : undefined}
                data-testid="test-view-live"
                onClick={() => setLens('live')}
              >
                <RailActivityGlyph size={14} />
              </button>
            </Tooltip>
            <Tooltip content="Env — Dev Servers, Setup, Viewports & Runner" placement="below">
              <button
                type="button"
                role="tab"
                className="wb-build-seg-btn"
                aria-selected={lens === 'env'}
                aria-label="Env"
                data-active={lens === 'env' ? 'true' : undefined}
                data-testid="test-view-env"
                onClick={() => setLens('env')}
              >
                <RailSlidersGlyph size={14} />
              </button>
            </Tooltip>
          </div>

          <Tooltip content="Refresh Test Discovery" placement="below">
            <button
              type="button"
              className="wb-stage-icon-btn"
              aria-label="Refresh Test Discovery"
              disabled={discovering}
              onClick={() => {
                void loadDiscovery();
                void loadSpec();
              }}
            >
              <GlyphReload mode="raw" size={15} color="inherit" />
            </button>
          </Tooltip>

          {isRunning ? (
            <Tooltip content="Stop Running Test" placement="below">
              <button
                type="button"
                className="wb-stage-icon-btn"
                data-tone="danger"
                aria-label="Stop Running Test"
                onClick={() => void handleStopRun()}
              >
                <GlyphStopCircle mode="raw" size={15} color="inherit" />
              </button>
            </Tooltip>
          ) : (
            <Tooltip content="Run All Tests & Checks" placement="below">
              <button
                type="button"
                className="wb-stage-icon-btn"
                aria-label="Run All Tests & Checks"
                onClick={handlePlayAllTests}
              >
                <GlyphPlay mode="raw" size={15} color="inherit" />
              </button>
            </Tooltip>
          )}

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

      {/* Main Scrollable Lens Surface */}
      <div className="wb-stage-scroll" style={{ paddingBottom: 96 }}>
        <div className="wb-stage-inner">
          {diffBanner}

          {/* ===== LENS 1: CASES ===== */}
          {lens === 'cases' && (
            <>
              <div className="wb-test-kpi-strip">
                <div className="wb-test-kpi">
                  <span className="wb-test-kpi-label">Test Files</span>
                  <span className="wb-test-kpi-val wb-mono">{testFiles.length}</span>
                </div>
                <div className="wb-test-kpi">
                  <span className="wb-test-kpi-label">Discovered Cases</span>
                  <span className="wb-test-kpi-val wb-mono">{discovery?.totalCases ?? 0}</span>
                </div>
                <div className="wb-test-kpi">
                  <span className="wb-test-kpi-label">Spec Coverage</span>
                  <span className="wb-test-kpi-val wb-mono">
                    {coverage.coveredCount} / {checklist.length}
                  </span>
                </div>
                <div className="wb-test-kpi">
                  <span className="wb-test-kpi-label">AI Trace Steps</span>
                  <span className="wb-test-kpi-val wb-mono">{aiSteps.length}</span>
                </div>
                <div className="wb-test-kpi-action">
                  {coverage.uncoveredIds.length > 0 && (
                    <button
                      type="button"
                      className="wb-btn-secondary"
                      style={{ height: 28, gap: 5 }}
                      onClick={handleGenerateMissingTests}
                    >
                      <GlyphSparkles mode="raw" size={13} color="inherit" />
                      <span>Add Missing Tests ({coverage.uncoveredIds.length})</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Section A: Discovered Automated Test Cases */}
              <div className="wb-card">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontWeight: 650 }}>Automated Test Cases</span>
                    <span className="wb-badge wb-badge-neutral wb-mono">
                      {discovery?.detectedRunner ?? 'scanning'}
                    </span>
                  </div>
                  <span style={{ fontSize: 11.5, color: 'var(--color-text-secondary)' }}>
                    Parsed from repository test files &amp; assert scripts
                  </span>
                </div>

                {discovering && testFiles.length === 0 ? (
                  <div style={{ color: 'var(--color-text-secondary)', fontSize: 12 }}>Scanning workspace for test files…</div>
                ) : testFiles.length === 0 ? (
                  <div style={{ color: 'var(--color-text-secondary)', fontSize: 12, lineHeight: 1.5 }}>
                    No test files detected yet. Click &ldquo;Add Missing Tests&rdquo; above or ask Project Chat to author unit/E2E tests.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {testFiles.map((file: DiscoveredTestFile) => {
                      const collapsed = collapsedFiles[file.filePath] === true;
                      const fileState = fileResults[file.filePath];
                      return (
                        <div key={file.filePath} className="wb-test-file-card">
                          <div className="wb-test-file-head">
                            <button
                              type="button"
                              className="wb-test-file-toggle"
                              onClick={() =>
                                setCollapsedFiles((prev) => ({
                                  ...prev,
                                  [file.filePath]: !prev[file.filePath],
                                }))
                              }
                            >
                              <span
                                style={{
                                  display: 'inline-flex',
                                  transform: collapsed ? 'rotate(-90deg)' : 'rotate(0deg)',
                                  transition: 'transform 120ms ease',
                                }}
                              >
                                <GlyphChevronDown mode="raw" size={14} color="inherit" />
                              </span>
                              <span className="wb-mono" style={{ fontWeight: 600, fontSize: 12 }}>
                                {file.filePath}
                              </span>
                              <span className="wb-badge wb-badge-neutral" style={{ fontSize: 10 }}>
                                {file.framework}
                              </span>
                              <span className="wb-badge wb-badge-neutral wb-mono" style={{ fontSize: 10 }}>
                                {file.cases.length} cases
                              </span>
                              {fileState && (
                                <span className={fileState === 'passed' ? 'wb-badge wb-badge-ok' : 'wb-badge wb-badge-danger'} style={{ fontSize: 10 }}>
                                  {fileState === 'passed' ? 'Passed' : 'Failed'}
                                </span>
                              )}
                            </button>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                              <Tooltip content="Open in Build → Code" placement="below">
                                <button
                                  type="button"
                                  className="wb-stage-icon-btn"
                                  style={{ width: 26, height: 26 }}
                                  aria-label={`Open ${file.filePath}`}
                                  onClick={() => handleOpenCode(file.filePath, 1)}
                                >
                                  <GlyphCode mode="raw" size={13} color="inherit" />
                                </button>
                              </Tooltip>
                              <button
                                type="button"
                                className="wb-btn-secondary"
                                style={{ height: 26, padding: '0 9px', fontSize: 11, gap: 4 }}
                                disabled={isRunning}
                                onClick={() => void handleRunCommand(file.runCommand, file.filePath, true)}
                              >
                                <GlyphPlay mode="raw" size={11} color="inherit" />
                                <span>Run File</span>
                              </button>
                            </div>
                          </div>

                          {!collapsed && (
                            <div className="wb-test-case-list">
                              {file.cases.map((tc) => (
                                <div key={tc.id} className="wb-test-case-row">
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: '1 1 auto' }}>
                                    <span className="wb-mono wb-test-line-num">L{tc.line}</span>
                                    {tc.suite && (
                                      <span className="wb-badge wb-badge-neutral" style={{ fontSize: 10, maxWidth: 150, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                        {tc.suite}
                                      </span>
                                    )}
                                    <span style={{ color: 'var(--color-text-primary)', lineHeight: 1.4, wordBreak: 'break-word' }}>
                                      {tc.title}
                                    </span>
                                  </div>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                                    <span className="wb-badge wb-badge-neutral wb-mono" style={{ fontSize: 10 }}>
                                      {tc.assertions} asserts
                                    </span>
                                    <button
                                      type="button"
                                      className="wb-test-inline-btn"
                                      onClick={() => handleOpenCode(tc.filePath, tc.line)}
                                    >
                                      Source
                                    </button>
                                    <button
                                      type="button"
                                      className="wb-test-inline-btn"
                                      onClick={() => handleFlagCase(tc)}
                                    >
                                      Review
                                    </button>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Section B: Locked Spec & Blueprint Verification Checklist */}
              <div className="wb-card">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ fontWeight: 650 }}>Verification Checklist</span>
                    <span className={failedItems.length > 0 ? 'wb-badge wb-badge-danger' : passedCount === checklist.length && checklist.length > 0 ? 'wb-badge wb-badge-ok' : 'wb-badge wb-badge-neutral'}>
                      {passedCount} / {checklist.length} passed
                    </span>
                    {failedItems.length > 0 && (
                      <span className="wb-badge wb-badge-danger">{failedItems.length} failed</span>
                    )}
                    {checklist.some((item) => item.status === 'pending') && (
                      <button
                        type="button"
                        className="wb-btn-secondary"
                        style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                        data-testid="test-signoff-manual-btn"
                        onClick={handleSignOffManualItems}
                      >
                        Sign Off Pending
                      </button>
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
                  Synced live from locked invariants in Requirements and Build Blueprint. Sign-off status is stored locally in SeaOtter.
                </div>

                {visibleChecklist.length === 0 ? (
                  <div style={{ color: 'var(--color-text-secondary)', padding: '6px 0' }}>
                    {checklist.length === 0
                      ? 'Lock invariants in Requirements or Build Blueprint to populate verification criteria automatically.'
                      : 'No verification items match the active filter.'}
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {visibleChecklist.map((item) => {
                      const matched = coverage.byCriterionId[item.id] ?? [];
                      const isStalePassed =
                        item.status === 'passed' &&
                        Boolean(item.verifiedAtSha) &&
                        item.verifiedAtSha !== currentDiffSignature;
                      return (
                        <div key={item.id} className="wb-verify-row" data-status={item.status}>
                          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, minWidth: 0, flex: '1 1 auto' }}>
                            <span className="wb-verify-meta">
                              <span className="wb-verify-source" data-source={item.source}>
                                {item.source === 'requirements' ? 'Req' : item.source === 'blueprint' ? 'Blueprint' : 'Manual'}
                              </span>
                              <span className="wb-badge wb-badge-neutral" style={{ fontSize: 10, padding: '1px 5px' }}>
                                {item.category}
                              </span>
                              {matched.length > 0 ? (
                                <Tooltip content={`Matched: ${matched.map((m) => `${m.filePath}:${m.line}`).join(', ')}`} placement="below">
                                  <span className="wb-badge wb-badge-ok" style={{ fontSize: 10, padding: '1px 5px' }}>
                                    {matched.length} linked
                                  </span>
                                </Tooltip>
                              ) : (
                                <span className="wb-badge wb-badge-warn" style={{ fontSize: 10, padding: '1px 5px' }}>
                                  Uncovered
                                </span>
                              )}
                              {isStalePassed && (
                                <span
                                  className="wb-badge wb-badge-warn"
                                  style={{ fontSize: 10, padding: '1px 6px' }}
                                  data-testid={`verify-stale-${item.id}`}
                                >
                                  Modified — Re-run Tests
                                </span>
                              )}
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
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}

          {/* ===== LENS 2: LIVE RUN ===== */}
          {lens === 'live' && (
            <>
              <div className="wb-card">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontWeight: 650 }}>Live Execution Stream</span>
                    {isRunning && (
                      <span className="wb-badge wb-badge-info" style={{ gap: 5 }}>
                        <GlyphLoadingCircle mode="raw" size={12} color="inherit" />
                        <span>Streaming</span>
                      </span>
                    )}
                    {!isRunning && lastRun && (
                      <span className={lastRun.ok ? 'wb-badge wb-badge-ok' : 'wb-badge wb-badge-danger'}>
                        {lastRun.ok ? `Passed (${lastRun.durationMs}ms)` : `Failed (exit ${lastRun.exitCode})`}
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: '1 1 320px', maxWidth: 480 }}>
                    <input
                      className="wb-input wb-mono"
                      style={{ height: 28, fontSize: 11.5 }}
                      value={verifyDraft}
                      onChange={(e) => setVerifyDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !isRunning) {
                          void handleRunCommand(verifyDraft.trim() || discovery?.suggestedCommand || undefined, undefined, false);
                        }
                      }}
                      placeholder={discovery?.suggestedCommand || 'e.g. npm test or node test-calc.mjs'}
                    />
                    {isRunning ? (
                      <button type="button" className="wb-btn-secondary" style={{ height: 28, flexShrink: 0 }} onClick={() => void handleStopRun()}>
                        Stop
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="wb-btn-primary"
                        style={{ height: 28, flexShrink: 0 }}
                        onClick={handlePlayAllTests}
                      >
                        Run
                      </button>
                    )}
                  </div>
                </div>

                {streamCases.length > 0 && (
                  <div className="wb-test-stream-cases">
                    {streamCases.map((row, idx) => (
                      <div key={`${row.title}-${idx}`} className="wb-test-stream-case" data-status={row.status}>
                        <span className="wb-test-stream-dot" />
                        <span style={{ flex: '1 1 auto', minWidth: 0 }}>{row.title}</span>
                        {row.durationMs !== undefined && (
                          <span className="wb-mono" style={{ fontSize: 10.5, color: 'var(--color-text-secondary)' }}>
                            {row.durationMs}ms
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {!streamLog && !isRunning ? (
                  <div style={{ color: 'var(--color-text-secondary)', fontSize: 12 }}>
                    No command output yet. Click &ldquo;Run&rdquo; above or trigger a single test file from the Cases lens.
                  </div>
                ) : (
                  <pre ref={logRef} className="wb-mono wb-test-log">
                    {streamLog || 'Waiting for process output…'}
                  </pre>
                )}

                {!isRunning && testFiles.length === 0 && (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                    <span style={{ fontSize: 11.5, color: 'var(--color-text-secondary)' }}>
                      Let AI inspect your workspace and author automated tests for this project.
                    </span>
                    <button
                      type="button"
                      className="wb-btn-primary"
                      data-testid="live-generate-tests-ai"
                      onClick={handleGenerateTestsWithAi}
                    >
                      ✨ Generate Tests with AI
                    </button>
                  </div>
                )}

                {!isRunning && lastRun && !lastRun.ok && (
                  <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <button type="button" className="wb-btn-primary" onClick={handleSendFailureToAi}>
                      Send Error to AI
                    </button>
                  </div>
                )}
              </div>

              {/* AI Verification Trace & Screenshots (reusing useProductionStore + resolveImage) */}
              <div className="wb-card">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontWeight: 650 }}>AI Verification Trace &amp; Captures</span>
                    <span className="wb-badge wb-badge-neutral wb-mono">{aiSteps.length} steps</span>
                  </div>
                  <span style={{ fontSize: 11.5, color: 'var(--color-text-secondary)' }}>
                    Live projection of frame checks, captures, and test commands from this session
                  </span>
                </div>

                {aiSteps.length === 0 ? (
                  <div style={{ color: 'var(--color-text-secondary)', fontSize: 12 }}>
                    No AI browser checks or test commands recorded in this session yet. Once AI runs frame checks, captures screenshots, or executes tests, every step appears here chronologically.
                  </div>
                ) : (
                  <div className="wb-test-trace-list">
                    {aiSteps.map((step, index) => {
                      const isExpanded = expandedSteps[step.id] === true;
                      const isFail = step.status === 'failed' || step.status === 'denied';
                      return (
                        <div key={step.id} className="wb-test-trace-item" data-status={isFail ? 'failed' : step.status === 'in_progress' ? 'running' : 'ok'}>
                          <div className="wb-test-trace-head">
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: '1 1 auto' }}>
                              <span className="wb-mono wb-test-step-idx">#{index + 1}</span>
                              <span className="wb-badge wb-badge-neutral" style={{ fontSize: 10 }}>
                                {step.category}
                              </span>
                              <span style={{ fontWeight: 600, fontSize: 12 }}>{step.title}</span>
                              {step.consoleErrorCount !== undefined && (
                                <span className={step.consoleErrorCount === 0 ? 'wb-badge wb-badge-ok' : 'wb-badge wb-badge-danger'} style={{ fontSize: 10 }}>
                                  {step.consoleErrorCount} console errors
                                </span>
                              )}
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                              {step.durationMs !== undefined && (
                                <span className="wb-mono" style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>
                                  {step.durationMs}ms
                                </span>
                              )}
                              <span className={isFail ? 'wb-badge wb-badge-danger' : step.status === 'in_progress' ? 'wb-badge wb-badge-info' : 'wb-badge wb-badge-ok'} style={{ fontSize: 10 }}>
                                {isFail ? 'Failed' : step.status === 'in_progress' ? 'Running' : 'OK'}
                              </span>
                              {(step.output || step.errorMessage) && (
                                <button
                                  type="button"
                                  className="wb-test-inline-btn"
                                  onClick={() => setExpandedSteps((prev) => ({ ...prev, [step.id]: !prev[step.id] }))}
                                >
                                  {isExpanded ? 'Hide' : 'Output'}
                                </button>
                              )}
                              {isFail && (
                                <button
                                  type="button"
                                  className="wb-test-inline-btn"
                                  style={{ color: '#be123c' }}
                                  onClick={() => handleSendStepFailureToAi(step)}
                                >
                                  Send to AI
                                </button>
                              )}
                            </div>
                          </div>

                          {step.detail && (
                            <div className="wb-mono" style={{ fontSize: 11, color: 'var(--color-text-secondary)', wordBreak: 'break-all' }}>
                              {step.detail}
                            </div>
                          )}

                          {step.images && step.images.length > 0 && (
                            <div className="wb-test-thumbs">
                              {step.images.map((img, i) => (
                                <ImageThumb
                                  key={`${step.id}-img-${i}`}
                                  imageId={img.id}
                                  alt={`${step.title} capture ${i + 1}`}
                                  onOpen={setLightboxUrl}
                                />
                              ))}
                            </div>
                          )}

                          {isExpanded && (step.errorMessage || step.output) && (
                            <pre className="wb-mono wb-test-log" style={{ maxHeight: 180 }}>
                              {step.errorMessage ?? step.output?.slice(0, 4000)}
                            </pre>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}

          {/* ===== LENS 3: ENV ===== */}
          {lens === 'env' && (
            <>
              <div className="wb-card">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontWeight: 650 }}>Dev Servers &amp; Project Setup</span>
                    <span className={liveServerCount > 0 ? 'wb-badge wb-badge-ok' : 'wb-badge wb-badge-neutral'}>
                      {liveServerCount > 0 ? `${liveServerCount} live` : setupSnapshot?.state ?? 'idle'}
                    </span>
                  </div>
                  {setupSnapshot?.state === 'failed' && (
                    <button type="button" className="wb-btn-primary" style={{ height: 28 }} onClick={() => void askProjectSetup()}>
                      Repair Setup with AI
                    </button>
                  )}
                </div>

                {servers.length === 0 && !setupSnapshot?.saved ? (
                  <div style={{ color: 'var(--color-text-secondary)', fontSize: 12 }}>
                    No managed dev servers active yet. Start the app from the Design canvas toolbar or ask Project Chat to configure project setup.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {servers.map((entry) => {
                      const isLive = entry.status === 'running' || entry.ports.some((p) => p.measured === 'live');
                      const primaryPort = entry.port ?? entry.ports[0]?.port;
                      return (
                        <div key={entry.entryId} className="wb-test-env-row">
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                            <span className={isLive ? 'wb-test-env-dot-ok' : 'wb-test-env-dot-idle'} />
                            <span style={{ fontWeight: 600 }}>{entry.folderName || entry.entryId}</span>
                            {primaryPort && (
                              <span className="wb-badge wb-badge-neutral wb-mono">
                                http://localhost:{primaryPort}
                              </span>
                            )}
                            <span className="wb-badge wb-badge-neutral" style={{ fontSize: 10 }}>
                              {entry.ownership}
                            </span>
                          </div>
                          {entry.ownership !== 'users-own' && (
                            <button
                              type="button"
                              className="wb-btn-secondary"
                              style={{ height: 26, fontSize: 11 }}
                              onClick={() =>
                                studio().serverIntent({
                                  press: isLive ? 'stop' : 'start',
                                  entryId: entry.entryId,
                                })
                              }
                            >
                              {isLive ? 'Stop' : 'Start'}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {setupSnapshot?.failure && (
                  <pre className="wb-mono wb-test-log" style={{ maxHeight: 140 }}>
                    {`${setupSnapshot.failure.stage}: ${setupSnapshot.failure.reason}\n${setupSnapshot.failure.outputTail}`}
                  </pre>
                )}
              </div>

              <div className="wb-card">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontWeight: 650 }}>Canvas Test Viewports</span>
                    <span className="wb-badge wb-badge-neutral wb-mono">{browserFrames.length} frames</span>
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button type="button" className="wb-btn-secondary" style={{ height: 26, gap: 4, fontSize: 11 }} onClick={() => void setStage('design')}>
                      <GlyphStageDesign mode="raw" size={12} color="inherit" />
                      <span>Canvas</span>
                    </button>
                    <button type="button" className="wb-btn-secondary" style={{ height: 26, gap: 4, fontSize: 11 }} onClick={() => void setStage('preview')}>
                      <GlyphStagePreview mode="raw" size={12} color="inherit" />
                      <span>Preview</span>
                    </button>
                  </div>
                </div>

                {browserFrames.length === 0 ? (
                  <div style={{ color: 'var(--color-text-secondary)', fontSize: 12 }}>
                    No browser frames placed on the canvas yet.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {browserFrames.map((frame) => (
                      <div key={frame.id} className="wb-test-env-row">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                          <GlyphFrame mode="raw" size={14} color="inherit" />
                          <span style={{ fontWeight: 600 }}>{frame.name}</span>
                          <span className="wb-badge wb-badge-neutral wb-mono">
                            {Math.round(frame.width)}×{Math.round(frame.height)}
                          </span>
                        </div>
                        <span className="wb-mono" style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>
                          {frame.content.homeUrl || 'unbound'}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="wb-card">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontWeight: 650 }}>Test Runner Configuration</span>
                  <span className="wb-badge wb-badge-neutral wb-mono">
                    Detected: {discovery?.detectedRunner ?? 'unknown'}
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input
                    className="wb-input wb-mono"
                    value={verifyDraft}
                    onChange={(e) => setVerifyDraft(e.target.value)}
                    placeholder={discovery?.suggestedCommand || 'e.g. npm run typecheck'}
                  />
                  <button
                    type="button"
                    className="wb-btn-secondary"
                    style={{ flexShrink: 0 }}
                    onClick={() => void saveProfile({ verifyCommand: verifyDraft.trim() })}
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    className="wb-btn-primary"
                    style={{ flexShrink: 0 }}
                    onClick={() => void handleRunCommand(verifyDraft.trim() || discovery?.suggestedCommand || undefined, undefined, true)}
                  >
                    Run Now
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Lightweight capture lightbox */}
      {lightboxUrl && (
        <div
          className="wb-test-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label="Capture preview"
        >
          <button
            type="button"
            aria-label="Close capture preview"
            onClick={() => setLightboxUrl(null)}
            style={{
              position: 'absolute',
              inset: 0,
              background: 'transparent',
              border: 'none',
              cursor: 'zoom-out',
            }}
          />
          <img
            src={lightboxUrl}
            alt="Full verification capture"
            className="wb-test-lightbox-img"
            style={{ position: 'relative', zIndex: 1 }}
          />
        </div>
      )}
    </div>
  );
}
