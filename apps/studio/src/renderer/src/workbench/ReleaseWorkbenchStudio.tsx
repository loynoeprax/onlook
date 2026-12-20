import { Tooltip } from '@astryxdesign/core/Tooltip';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ArtifactCreated,
  ArtifactId,
  DeployLogRequest,
  DeployStreamEvent,
  ReleaseOverviewResult,
  ReleaseTagRequest,
  ReleaseTagResult,
  ReleaseWorkflowRun,
  WorkbenchCommitRequest,
  WorkbenchCommitResult,
  WorkbenchCreatePrRequest,
  WorkbenchCreatePrResult,
  WorkbenchFileDiffResult,
} from '@studio/events';
import {
  GlyphBranch,
  GlyphCode,
  GlyphLoadingCircle,
  GlyphPlay,
  GlyphReload,
  GlyphSparkles,
  GlyphStageTest,
  GlyphStopCircle,
} from '../icons/glyphs.js';
import { useCodeStore } from '../code/store.js';
import { useWorkspaceStore } from '../workspace/store.js';
import { useGitStatusStore } from '../git-status/store.js';
import {
  primeArtifactListing,
  refreshArtifactListing,
  useArtifactListing,
} from '../canvas/sample/listing.js';
import { studio } from '../bridge.js';
import { RailActivityGlyph, RailComponentsGlyph } from './RailGlyphs.js';
import {
  buildDeployErrorContext,
  findFirstErrorLineIndex,
  parseDeployLogLines,
} from './releaseLogs.js';
import { useWorkbenchStore } from './store.js';
import './workbench.css';

type ReleaseLens = 'ship' | 'deployments' | 'assets';

const LOG_CHAR_CAP = 120_000;

function formatRelative(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  if (diffSec < 3600) return `${Math.round(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.round(diffSec / 3600)}h ago`;
  return `${Math.round(diffSec / 86400)}d ago`;
}

function runBadgeClass(run: ReleaseWorkflowRun): string {
  if (run.status === 'in_progress' || run.status === 'queued') return 'wb-badge wb-badge-info';
  if (run.conclusion === 'success') return 'wb-badge wb-badge-ok';
  if (run.conclusion === 'failure' || run.conclusion === 'timed_out') return 'wb-badge wb-badge-danger';
  return 'wb-badge wb-badge-neutral';
}

function runStatusLabel(run: ReleaseWorkflowRun): string {
  if (run.status === 'in_progress') return 'In Progress';
  if (run.status === 'queued') return 'Queued';
  if (run.conclusion === 'success') return 'Success';
  if (run.conclusion === 'failure') return 'Failure';
  if (run.conclusion === 'cancelled') return 'Cancelled';
  if (run.conclusion === 'skipped') return 'Skipped';
  return run.conclusion || run.status;
}

async function safeInspectRelease(workspacePath: string): Promise<ReleaseOverviewResult | null> {
  try {
    return await studio().workbenchInspectRelease({ workspacePath });
  } catch {
    return null;
  }
}

async function safeCommitRelease(req: WorkbenchCommitRequest): Promise<WorkbenchCommitResult> {
  try {
    return await studio().workbenchCommit(req);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Commit failed' };
  }
}

async function safeCreateReleaseTag(req: ReleaseTagRequest): Promise<ReleaseTagResult> {
  try {
    return await studio().workbenchCreateTag(req);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Failed to create tag' };
  }
}

async function safeFetchFileDiff(
  workspacePath: string,
  filePath: string,
): Promise<WorkbenchFileDiffResult> {
  try {
    return await studio().workbenchFileDiff({ workspacePath, filePath });
  } catch (error) {
    return {
      ok: false,
      filePath,
      diff: '',
      error: error instanceof Error ? error.message : 'Failed to load file diff',
    };
  }
}

async function safeCreatePullRequest(
  req: WorkbenchCreatePrRequest,
): Promise<WorkbenchCreatePrResult> {
  try {
    return await studio().workbenchCreatePr(req);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Failed to create Pull Request' };
  }
}

function dispatchReleaseWorkbenchPrompt(prompt: string): void {
  window.dispatchEvent(
    new CustomEvent('seaotter:send-chat-prompt', {
      detail: { prompt },
    }),
  );
}

async function safeStartDeployLog(
  req: DeployLogRequest,
): Promise<{ ok: true; streamId: string } | { ok: false; error: string }> {
  try {
    const res = await studio().workbenchStartDeployLog(req);
    if (!res.ok) {
      return { ok: false, error: res.error ?? 'Failed to start log stream.' };
    }
    return { ok: true, streamId: res.streamId };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Failed to start log stream.' };
  }
}

async function safeStopDeployLog(
  workspacePath: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await studio().workbenchStopDeployLog({ workspacePath });
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Failed to stop log stream.' };
  }
}

async function safeCreateArtifact(req: {
  title?: string;
  workspacePath?: string;
}): Promise<{ ok: true; created: ArtifactCreated } | { ok: false; error: string }> {
  try {
    const created = await studio().artifactCreate(req);
    return { ok: true, created };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Failed to save design asset.' };
  }
}

async function safeExportArtifact(
  artifactId: ArtifactId,
): Promise<
  | { ok: true; result: Awaited<ReturnType<ReturnType<typeof studio>['artifactExport']>> }
  | { ok: false; error: string }
> {
  try {
    const result = await studio().artifactExport({ artifactId, format: 'html' });
    return { ok: true, result };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Failed to export design asset.' };
  }
}

function deriveRepoDisplayName(workspaceName: string | undefined, sourceRepoName: string | undefined, workspacePath: string): string {
  if (workspaceName?.trim()) return workspaceName.trim();
  if (sourceRepoName?.trim()) return sourceRepoName.trim();
  const tail = workspacePath.split(/[\\/]/).filter(Boolean).pop();
  return tail || 'Project';
}

export function ReleaseWorkbenchStudio({
  diffBanner,
}: {
  diffBanner?: React.ReactNode;
}): React.JSX.Element {
  const workspace = useWorkspaceStore((s) => s.workspace);
  const profile = useWorkbenchStore((s) => s.profile);
  const diffReport = useWorkbenchStore((s) => s.diffReport);
  const verifyResult = useWorkbenchStore((s) => s.verifyResult);
  const refreshDiff = useWorkbenchStore((s) => s.refreshDiff);
  const saveProfile = useWorkbenchStore((s) => s.saveProfile);
  const setStage = useWorkbenchStore((s) => s.setStage);
  const setBuildView = useWorkbenchStore((s) => s.setBuildView);
  const selectLeftNavTab = useWorkbenchStore((s) => s.selectLeftNavTab);

  const gitRow = useGitStatusStore((s) =>
    workspace?.workspacePath ? s.rows[workspace.workspacePath] : undefined,
  );
  const artifactRecords = useArtifactListing((s) => s.records);
  const artifactError = useArtifactListing((s) => s.error);

  const workspacePath = workspace?.workspacePath ?? profile?.workspacePath ?? '';
  const repoName = deriveRepoDisplayName(workspace?.workspaceName, workspace?.sourceRepoName, workspacePath);
  const isProjectReady =
    Boolean(workspacePath) &&
    profile?.workspacePath === workspacePath &&
    (!diffReport || diffReport.workspacePath === workspacePath);

  const [lens, setLens] = useState<ReleaseLens>('ship');
  const [overview, setOverview] = useState<ReleaseOverviewResult | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(false);

  // Ship state
  const [commitMessage, setCommitMessage] = useState('');
  const [committing, setCommitting] = useState(false);
  const [shipNotice, setShipNotice] = useState<{ tone: 'info' | 'ok' | 'danger'; text: string } | null>(null);
  const [uncheckedFiles, setUncheckedFiles] = useState<Record<string, boolean>>({});
  const [confirmGatePush, setConfirmGatePush] = useState<boolean | null>(null);
  const [tagName, setTagName] = useState('');
  const [tagMessage, setTagMessage] = useState('');
  const [tagging, setTagging] = useState(false);
  const [expandedDiffs, setExpandedDiffs] = useState<Record<string, boolean>>({});
  const [fileDiffs, setFileDiffs] = useState<
    Record<string, { loading: boolean; diff: string; truncated?: boolean; error?: string }>
  >({});
  const [prTitle, setPrTitle] = useState('');
  const [prBody, setPrBody] = useState('');
  const [creatingPr, setCreatingPr] = useState(false);
  const [createdPrUrl, setCreatedPrUrl] = useState<string | null>(null);

  // Live deployment log stream state
  const [deployDraft, setDeployDraft] = useState(profile?.deployCommand ?? '');
  const [isStreamingLog, setIsStreamingLog] = useState(false);
  const [streamLabel, setStreamLabel] = useState('');
  const [streamSource, setStreamSource] = useState<'command' | 'gh-run-watch' | 'gh-run-log' | 'gh-run-rerun' | null>(null);
  const [streamRunId, setStreamRunId] = useState<number | null>(null);
  const [streamLog, setStreamLog] = useState('');
  const [streamDone, setStreamDone] = useState<{ ok: boolean; exitCode: number; durationMs: number } | null>(null);
  const logRef = useRef<HTMLDivElement | null>(null);
  const activeStreamIdRef = useRef<string | null>(null);
  const rerunPollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedWorkspaceRef = useRef(workspacePath);
  const lastAssetWorkspaceRef = useRef('');

  // Assets state
  const [assetTitle, setAssetTitle] = useState(() =>
    workspacePath ? `${repoName} · Design Asset` : '',
  );
  const [savingAsset, setSavingAsset] = useState(false);
  const [assetNotice, setAssetNotice] = useState<string | null>(null);

  useEffect(() => {
    mountedWorkspaceRef.current = workspacePath;
    setExpandedDiffs({});
    setFileDiffs({});
    setPrTitle('');
    setPrBody('');
    setCreatedPrUrl(null);
    return () => {
      mountedWorkspaceRef.current = '';
    };
  }, [workspacePath]);

  useEffect(() => {
    setDeployDraft(profile?.deployCommand ?? '');
  }, [profile?.workspacePath, profile?.deployCommand]);

  useEffect(() => {
    if (!workspacePath) {
      lastAssetWorkspaceRef.current = '';
      setAssetTitle('');
      return;
    }
    if (lastAssetWorkspaceRef.current !== workspacePath) {
      lastAssetWorkspaceRef.current = workspacePath;
      setAssetTitle(`${repoName} · Design Asset`);
    }
  }, [workspacePath, repoName]);

  const loadOverview = useCallback(async () => {
    if (!workspacePath) {
      setOverview(null);
      return;
    }
    const targetPath = workspacePath;
    setLoadingOverview(true);
    const res = await safeInspectRelease(targetPath);
    if (mountedWorkspaceRef.current !== targetPath) return;
    setLoadingOverview(false);
    if (res) {
      setOverview(res);
    }
  }, [workspacePath]);

  useEffect(() => {
    void loadOverview();
    void primeArtifactListing();
  }, [loadOverview]);

  useEffect(() => {
    if (!workspacePath) return;
    return studio().onDeployStream((ev: DeployStreamEvent) => {
      if (ev.workspacePath !== workspacePath) return;
      if (ev.kind === 'start') {
        activeStreamIdRef.current = ev.streamId;
        setIsStreamingLog(true);
        setStreamLabel(ev.label ?? '');
        setStreamSource(ev.source);
        setStreamRunId(ev.runId ?? null);
        setStreamLog('');
        setStreamDone(null);
      } else if (ev.kind === 'chunk' && ev.chunk) {
        if (activeStreamIdRef.current !== null && ev.streamId !== activeStreamIdRef.current) return;
        setStreamLog((prev) => {
          const next = prev + ev.chunk!;
          return next.length > LOG_CHAR_CAP ? next.slice(-LOG_CHAR_CAP) : next;
        });
      } else if (ev.kind === 'done') {
        if (activeStreamIdRef.current !== null && ev.streamId !== activeStreamIdRef.current) return;
        setIsStreamingLog(false);
        setStreamDone({
          ok: ev.ok === true,
          exitCode: ev.exitCode ?? (ev.ok ? 0 : 1),
          durationMs: ev.durationMs ?? 0,
        });
        if (ev.source === 'gh-run-watch' || ev.source === 'gh-run-rerun') {
          void loadOverview();
          if (ev.source === 'gh-run-rerun') {
            if (rerunPollTimerRef.current) clearTimeout(rerunPollTimerRef.current);
            rerunPollTimerRef.current = setTimeout(() => {
              rerunPollTimerRef.current = null;
              void loadOverview();
            }, 2500);
          }
        }
      }
    });
  }, [workspacePath, loadOverview]);

  useEffect(() => {
    return () => {
      if (rerunPollTimerRef.current) {
        clearTimeout(rerunPollTimerRef.current);
        rerunPollTimerRef.current = null;
      }
    };
  }, []);

  const hasActiveWorkflow = useMemo(
    () => (overview?.workflows ?? []).some((w) => w.status === 'in_progress' || w.status === 'queued'),
    [overview],
  );

  // Auto-poll workflow runs while any CI run is active
  useEffect(() => {
    if (!hasActiveWorkflow || !workspacePath) return;
    const timer = setInterval(() => {
      void loadOverview();
    }, 6_000);
    return () => clearInterval(timer);
  }, [hasActiveWorkflow, workspacePath, loadOverview]);

  const parsedLogLines = useMemo(() => parseDeployLogLines(streamLog), [streamLog]);
  const errorLinesCount = useMemo(
    () => parsedLogLines.reduce((acc, line) => acc + (line.severity === 'error' ? 1 : 0), 0),
    [parsedLogLines],
  );
  const firstErrorIndex = useMemo(() => findFirstErrorLineIndex(parsedLogLines), [parsedLogLines]);

  const scrollToFirstError = useCallback(() => {
    const container = logRef.current;
    if (!container) return;
    const target = container.querySelector<HTMLElement>('[data-first-error="true"]');
    if (!target) return;
    container.scrollTop = Math.max(0, target.offsetTop - Math.round(container.clientHeight * 0.35));
  }, []);

  useEffect(() => {
    if (isStreamingLog && logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    } else if (!isStreamingLog && streamDone && firstErrorIndex >= 0) {
      const raf = requestAnimationFrame(() => scrollToFirstError());
      return () => cancelAnimationFrame(raf);
    }
    return undefined;
  }, [streamLog, isStreamingLog, streamDone, firstErrorIndex, scrollToFirstError]);

  const branchLabel = overview?.branch || gitRow?.measurement.branch || diffReport?.branch || workspace?.branchName || 'main';
  const ahead = overview?.ahead ?? gitRow?.measurement.ahead ?? 0;
  const behind = overview?.behind ?? gitRow?.measurement.behind ?? 0;
  const repoSlug = overview?.repoSlug || gitRow?.measurement.repo;
  const hasRemote = Boolean(repoSlug) || gitRow?.measurement.origin === 'github' || gitRow?.measurement.origin === 'other';
  const latestWorkflow = overview?.workflows[0];
  const criteria = profile?.acceptanceCriteria ?? [];
  const passedCriteria = criteria.filter((c) => c.status === 'passed').length;
  const failedCriteria = criteria.filter((c) => c.status === 'failed').length;
  const changedCount = diffReport?.files.length ?? 0;

  const handleOpenCode = (filePath: string): void => {
    void useCodeStore.getState().open(filePath, 1);
    setBuildView('code');
    void setStage('develop');
  };

  const allChangedPaths = useMemo(() => (diffReport?.files ?? []).map((f) => f.path), [diffReport]);
  const selectedChangedPaths = useMemo(
    () => allChangedPaths.filter((p) => !uncheckedFiles[p]),
    [allChangedPaths, uncheckedFiles],
  );
  const hasReleaseRisk = Boolean(diffReport?.hasRisk) || failedCriteria > 0;

  const handleCommit = async (push: boolean, bypassGate = false): Promise<void> => {
    if (!isProjectReady) return;
    if (allChangedPaths.length > 0 && selectedChangedPaths.length === 0) {
      setShipNotice({ tone: 'danger', text: 'Select at least one changed file below to commit.' });
      return;
    }
    if (hasReleaseRisk && !bypassGate) {
      setConfirmGatePush(push);
      return;
    }
    const targetPath = workspacePath;
    setConfirmGatePush(null);
    setCommitting(true);
    setShipNotice(null);
    const selective = selectedChangedPaths.length < allChangedPaths.length;
    const res = await safeCommitRelease({
      workspacePath: targetPath,
      message: commitMessage.trim() || `feat: update ${repoName}`,
      push,
      ...(selective ? { files: selectedChangedPaths } : {}),
    });
    if (mountedWorkspaceRef.current !== targetPath) return;
    setCommitting(false);
    if (res.ok) {
      setShipNotice({ tone: 'ok', text: res.message ?? 'Committed successfully.' });
      setCommitMessage('');
      setUncheckedFiles({});
      setExpandedDiffs({});
      setFileDiffs({});
      await Promise.all([refreshDiff(targetPath), loadOverview()]);
      if (mountedWorkspaceRef.current === targetPath && push && repoSlug) {
        setLens('deployments');
      }
    } else {
      setShipNotice({ tone: 'danger', text: `Commit failed: ${res.error ?? 'Unknown error'}` });
    }
  };

  const handleCreateTag = async (): Promise<void> => {
    if (!isProjectReady || !tagName.trim()) return;
    const targetPath = workspacePath;
    setTagging(true);
    setShipNotice(null);
    const res = await safeCreateReleaseTag({
      workspacePath: targetPath,
      tag: tagName.trim(),
      ...(tagMessage.trim() ? { message: tagMessage.trim() } : {}),
      push: Boolean(repoSlug),
    });
    if (mountedWorkspaceRef.current !== targetPath) return;
    setTagging(false);
    if (res.ok) {
      setShipNotice({
        tone: 'ok',
        text: res.pushed ? `Created and pushed tag ${res.tag}.` : `Created local tag ${res.tag}.`,
      });
      setTagName('');
      setTagMessage('');
      await loadOverview();
    } else {
      setShipNotice({ tone: 'danger', text: res.error });
    }
  };

  const handleDraftWithAi = (): void => {
    const filesSummary = (diffReport?.files ?? [])
      .slice(0, 12)
      .map((f) => `- ${f.path} (+${f.added}/-${f.deleted})`)
      .join('\n');
    dispatchReleaseWorkbenchPrompt(
      `Draft a concise conventional commit message and 3-bullet release note for branch \`${branchLabel}\`:\n\n${filesSummary || '(working tree clean — summarize recent changes)'}`,
    );
  };

  const handleToggleFileDiff = async (filePath: string): Promise<void> => {
    if (!workspacePath) return;
    const isCurrentlyOpen = expandedDiffs[filePath] === true;
    if (isCurrentlyOpen) {
      setExpandedDiffs((prev) => ({ ...prev, [filePath]: false }));
      return;
    }
    const targetPath = workspacePath;
    setExpandedDiffs((prev) => ({ ...prev, [filePath]: true }));
    setFileDiffs((prev) => ({
      ...prev,
      [filePath]: { loading: true, diff: prev[filePath]?.diff ?? '' },
    }));
    const res = await safeFetchFileDiff(targetPath, filePath);
    if (mountedWorkspaceRef.current !== targetPath) return;
    setFileDiffs((prev) => ({
      ...prev,
      [filePath]: res.ok
        ? {
            loading: false,
            diff: res.diff,
            ...(res.truncated ? { truncated: true } : {}),
          }
        : {
            loading: false,
            diff: '',
            error: res.error ?? 'Failed to load diff.',
          },
    }));
  };

  const handleCreatePr = async (): Promise<void> => {
    if (!isProjectReady || !workspacePath) return;
    const targetPath = workspacePath;
    const effectiveTitle = prTitle.trim() || commitMessage.trim() || `feat: ${branchLabel}`;
    setCreatingPr(true);
    setShipNotice(null);
    const res = await safeCreatePullRequest({
      workspacePath: targetPath,
      title: effectiveTitle,
      ...(prBody.trim() ? { body: prBody.trim() } : {}),
    });
    if (mountedWorkspaceRef.current !== targetPath) return;
    setCreatingPr(false);
    if (res.ok) {
      setCreatedPrUrl(res.url);
      setShipNotice({ tone: 'ok', text: `Created Pull Request on ${res.branch}: ${res.url}` });
      await loadOverview();
    } else {
      setShipNotice({ tone: 'danger', text: res.error });
    }
  };

  const startGhStream = async (
    kind: 'gh-run-watch' | 'gh-run-log' | 'gh-run-rerun',
    run: ReleaseWorkflowRun,
    failedOnly = false,
  ): Promise<void> => {
    if (!workspacePath || !repoSlug) return;
    const targetPath = workspacePath;
    setLens('deployments');
    setStreamDone(null);
    setStreamLog('');
    setStreamLabel(
      kind === 'gh-run-watch'
        ? `gh run watch ${run.id}`
        : kind === 'gh-run-rerun'
          ? `gh run rerun ${run.id}`
          : failedOnly
            ? `Failed logs · run ${run.id}`
            : `Deployment logs · run ${run.id}`,
    );
    setStreamSource(kind);
    setStreamRunId(run.id);
    setIsStreamingLog(true);
    const res = await safeStartDeployLog({
      workspacePath: targetPath,
      kind,
      repoSlug,
      runId: run.id,
      failedOnly,
    });
    if (mountedWorkspaceRef.current !== targetPath) return;
    if (!res.ok) {
      activeStreamIdRef.current = null;
      setIsStreamingLog(false);
      setStreamLog(res.error);
      setStreamDone({ ok: false, exitCode: 1, durationMs: 0 });
    } else {
      activeStreamIdRef.current = res.streamId;
    }
  };

  const startCustomDeploy = async (): Promise<void> => {
    const cmd = deployDraft.trim();
    if (!workspacePath || !cmd) return;
    const targetPath = workspacePath;
    setLens('deployments');
    if (profile?.workspacePath === targetPath && cmd !== profile.deployCommand) {
      await saveProfile({ deployCommand: cmd });
      if (mountedWorkspaceRef.current !== targetPath) return;
    }
    setStreamDone(null);
    setStreamLog('');
    setStreamLabel(cmd);
    setStreamSource('command');
    setStreamRunId(null);
    setIsStreamingLog(true);
    const res = await safeStartDeployLog({
      workspacePath: targetPath,
      kind: 'command',
      command: cmd,
    });
    if (mountedWorkspaceRef.current !== targetPath) return;
    if (!res.ok) {
      activeStreamIdRef.current = null;
      setIsStreamingLog(false);
      setStreamLog(res.error);
      setStreamDone({ ok: false, exitCode: 1, durationMs: 0 });
    } else {
      activeStreamIdRef.current = res.streamId;
    }
  };

  const handleStopStream = async (): Promise<void> => {
    if (!workspacePath) return;
    const targetPath = workspacePath;
    const res = await safeStopDeployLog(targetPath);
    if (mountedWorkspaceRef.current !== targetPath) return;
    setIsStreamingLog(false);
    if (!res.ok) {
      setStreamLog((prev) => (prev ? `${prev}\n${res.error}` : res.error));
    }
  };

  const handleSendDeployErrorToAi = (): void => {
    const context = buildDeployErrorContext(streamLog, 3000) || 'No log output captured.';
    dispatchReleaseWorkbenchPrompt(
      `Deployment log stream "${streamLabel || 'deploy'}" failed${streamRunId ? ` (run #${streamRunId})` : ''}. Diagnose and fix the failure:\n\n\`\`\`\n${context}\n\`\`\``,
    );
  };

  const activeStreamRun = overview?.workflows.find((w) => w.id === streamRunId);
  const hasDeployFailure =
    !isStreamingLog &&
    Boolean(streamLog) &&
    (streamDone?.ok === false ||
      activeStreamRun?.conclusion === 'failure' ||
      activeStreamRun?.conclusion === 'timed_out' ||
      streamLabel.startsWith('Failed logs') ||
      errorLinesCount > 0);

  const handleSaveAsset = async (): Promise<void> => {
    if (!workspacePath) return;
    const targetPath = workspacePath;
    setSavingAsset(true);
    setAssetNotice(null);
    const res = await safeCreateArtifact({
      title: assetTitle.trim() || undefined,
      workspacePath: targetPath,
    });
    if (mountedWorkspaceRef.current !== targetPath) return;
    setSavingAsset(false);
    if (!res.ok) {
      setAssetNotice(`Failed to save design asset: ${res.error}`);
      return;
    }
    const { created } = res;
    if ('ok' in created && created.ok) {
      setAssetNotice(`Saved "${created.artifact.title}" (${created.artifact.id.slice(0, 8)}). Reusable in Design → Samples.`);
      await refreshArtifactListing();
    } else {
      setAssetNotice('Failed to save design asset. Verify an active project HTML entry or canvas frame exists.');
    }
  };

  const handleExportAsset = async (artifactId: ArtifactId): Promise<void> => {
    const targetPath = workspacePath;
    setAssetNotice(null);
    const wrapped = await safeExportArtifact(artifactId);
    if (mountedWorkspaceRef.current !== targetPath) return;
    if (!wrapped.ok) {
      setAssetNotice(`Export failed: ${wrapped.error}`);
      return;
    }
    const res = wrapped.result;
    if (res.outcome === 'saved') {
      setAssetNotice(`Exported ${res.name}${res.location ? ` to ${res.location}` : ''}.`);
    } else if (res.outcome === 'refused') {
      setAssetNotice(`Export refused: ${res.reason}`);
    }
  };

  const handleCopyUrl = (url: string): void => {
    void navigator.clipboard?.writeText(url);
    setShipNotice({ tone: 'info', text: `Copied ${url}` });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      {/* Unified monochrome top bar matching Build & Test */}
      <div className="wb-test-topbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <span style={{ fontWeight: 650, fontSize: 13 }}>Release</span>
          {isStreamingLog || hasActiveWorkflow ? (
            <span className="wb-badge wb-badge-info" style={{ gap: 6 }}>
              <span className="wb-breathe-dot" style={{ width: 5.5, height: 5.5 }} aria-hidden="true" />
              <span>{isStreamingLog ? 'Streaming Logs…' : 'Deploying…'}</span>
            </span>
          ) : (
            <span className={diffReport?.hasRisk ? 'wb-badge wb-badge-danger' : 'wb-badge wb-badge-neutral'}>
              {branchLabel} · {changedCount} changed
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
          <div className="wb-build-seg" role="tablist" aria-label="Release view">
            <Tooltip content="Ship — Pre-flight Gate, Diff, Commit & Tag" placement="below">
              <button
                type="button"
                role="tab"
                className="wb-build-seg-btn"
                aria-selected={lens === 'ship'}
                aria-label="Ship"
                data-active={lens === 'ship' ? 'true' : undefined}
                data-testid="release-view-ship"
                onClick={() => setLens('ship')}
              >
                <GlyphBranch mode="raw" size={14} color="inherit" />
              </button>
            </Tooltip>
            <Tooltip content="Deployments — Live CI/CD Logs, Endpoint & Commits" placement="below">
              <button
                type="button"
                role="tab"
                className="wb-build-seg-btn"
                aria-selected={lens === 'deployments'}
                aria-label="Deployments"
                data-active={lens === 'deployments' ? 'true' : undefined}
                data-testid="release-view-deployments"
                onClick={() => setLens('deployments')}
              >
                <RailActivityGlyph size={14} />
              </button>
            </Tooltip>
            <Tooltip content="Assets — Global Design Asset Library" placement="below">
              <button
                type="button"
                role="tab"
                className="wb-build-seg-btn"
                aria-selected={lens === 'assets'}
                aria-label="Assets"
                data-active={lens === 'assets' ? 'true' : undefined}
                data-testid="release-view-assets"
                onClick={() => setLens('assets')}
              >
                <RailComponentsGlyph size={14} />
              </button>
            </Tooltip>
          </div>

          <Tooltip content="Refresh Release Status" placement="below">
            <button
              type="button"
              className="wb-stage-icon-btn"
              aria-label="Refresh Release Status"
              disabled={loadingOverview}
              onClick={() => {
                void refreshDiff();
                void loadOverview();
                void refreshArtifactListing();
              }}
            >
              <GlyphReload mode="raw" size={15} color="inherit" />
            </button>
          </Tooltip>

          {isStreamingLog && (
            <Tooltip content="Stop Live Log Stream" placement="below">
              <button
                type="button"
                className="wb-stage-icon-btn"
                data-tone="danger"
                aria-label="Stop Live Log Stream"
                onClick={() => void handleStopStream()}
              >
                <GlyphStopCircle mode="raw" size={15} color="inherit" />
              </button>
            </Tooltip>
          )}

          <Tooltip content="Back to Test" placement="below">
            <button
              type="button"
              className="wb-stage-icon-btn"
              aria-label="Back to Test"
              onClick={() => void setStage('test')}
            >
              <GlyphStageTest mode="raw" size={15} color="inherit" />
            </button>
          </Tooltip>
        </div>
      </div>

      {/* Main Scrollable Area */}
      <div className="wb-stage-scroll">
        <div className="wb-stage-inner">
          {diffBanner}

          {/* ===== LENS 1: SHIP ===== */}
          {lens === 'ship' && (
            <>
              <div className="wb-rel-gate-grid">
                <button
                  type="button"
                  className="wb-rel-gate-tile"
                  onClick={() => setLens('ship')}
                >
                  <span className="wb-test-kpi-label">Diff Guard</span>
                  <span className={diffReport?.hasRisk ? 'wb-rel-gate-val wb-rel-tone-danger' : 'wb-rel-gate-val wb-rel-tone-ok'}>
                    {diffReport?.hasRisk ? 'Risk Flagged' : changedCount === 0 ? 'Clean' : `${changedCount} changed`}
                  </span>
                </button>
                <button
                  type="button"
                  className="wb-rel-gate-tile"
                  onClick={() => void setStage('test')}
                >
                  <span className="wb-test-kpi-label">Test Sign-off</span>
                  <span
                    className={
                      failedCriteria > 0 || (verifyResult && !verifyResult.ok)
                        ? 'wb-rel-gate-val wb-rel-tone-danger'
                        : verifyResult?.ok && criteria.length === 0
                          ? 'wb-rel-gate-val wb-rel-tone-ok'
                          : 'wb-rel-gate-val'
                    }
                  >
                    {criteria.length > 0
                      ? `${passedCriteria} / ${criteria.length} passed`
                      : verifyResult
                        ? verifyResult.ok
                          ? 'Auto Passed'
                          : 'Auto Failed'
                        : 'Pending'}
                  </span>
                </button>
                <div className="wb-rel-gate-tile" title={branchLabel}>
                  <span className="wb-test-kpi-label">Branch Sync</span>
                  <span className="wb-rel-gate-val wb-mono">
                    {!hasRemote
                      ? 'Local only'
                      : ahead === 0 && behind === 0
                        ? 'Synced'
                        : `↑${ahead} ↓${behind}`}
                  </span>
                </div>
                <button
                  type="button"
                  className="wb-rel-gate-tile"
                  onClick={() => setLens('deployments')}
                >
                  <span className="wb-test-kpi-label">Latest CI</span>
                  <span
                    className={
                      latestWorkflow?.conclusion === 'success'
                        ? 'wb-rel-gate-val wb-rel-tone-ok'
                        : latestWorkflow?.conclusion === 'failure'
                          ? 'wb-rel-gate-val wb-rel-tone-danger'
                          : 'wb-rel-gate-val'
                    }
                    style={!latestWorkflow && !hasRemote ? { color: 'var(--color-text-secondary)' } : undefined}
                  >
                    {latestWorkflow ? runStatusLabel(latestWorkflow) : !hasRemote ? 'Local (no CI)' : 'None'}
                  </span>
                </button>
              </div>

              <div className="wb-card">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontWeight: 650 }}>{hasRemote ? 'Commit & Push' : 'Commit Locally'}</span>
                  <button
                    type="button"
                    className="wb-btn-secondary"
                    style={{ height: 26, fontSize: 11, gap: 4 }}
                    onClick={handleDraftWithAi}
                  >
                    <GlyphSparkles mode="raw" size={12} color="inherit" />
                    <span>Draft with AI</span>
                  </button>
                </div>
                <input
                  className="wb-input"
                  value={commitMessage}
                  onChange={(e) => setCommitMessage(e.target.value)}
                  placeholder={`e.g. feat(${repoName}): ship desktop and mobile UI`}
                />
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  {hasRemote ? (
                    <>
                      <button
                        type="button"
                        className="wb-btn-primary"
                        disabled={committing || !isProjectReady}
                        onClick={() => void handleCommit(true)}
                      >
                        {committing ? 'Committing…' : 'Commit & Push'}
                      </button>
                      <button
                        type="button"
                        className="wb-btn-secondary"
                        disabled={committing || !isProjectReady}
                        onClick={() => void handleCommit(false)}
                      >
                        Commit Locally
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="wb-btn-primary"
                      disabled={committing || !isProjectReady}
                      onClick={() => void handleCommit(false)}
                    >
                      {committing ? 'Committing…' : 'Commit Locally'}
                    </button>
                  )}
                  {latestWorkflow && (
                    <button
                      type="button"
                      className="wb-btn-secondary"
                      onClick={() => void startGhStream(hasActiveWorkflow ? 'gh-run-watch' : 'gh-run-log', latestWorkflow)}
                    >
                      {hasActiveWorkflow ? 'Watch Live CI Logs' : 'View Latest Deploy Logs'}
                    </button>
                  )}
                </div>
                {confirmGatePush !== null && (
                  <div
                    className="wb-guard-banner"
                    style={{
                      padding: '10px 12px',
                      borderRadius: 8,
                      border: '1px solid rgba(190, 18, 60, 0.28)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      flexWrap: 'wrap',
                    }}
                  >
                    <span style={{ fontSize: 12, fontWeight: 500 }}>
                      Pre-flight warning:{' '}
                      {[
                        diffReport?.hasRisk ? 'Diff Guard flagged protected deletions' : '',
                        failedCriteria > 0 ? `${failedCriteria} verification check(s) marked failed` : '',
                      ]
                        .filter(Boolean)
                        .join(' & ')}
                      . Proceed anyway?
                    </span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="wb-btn-danger"
                        disabled={committing || !isProjectReady}
                        onClick={() => void handleCommit(confirmGatePush, true)}
                      >
                        Confirm &amp; Proceed
                      </button>
                      <button
                        type="button"
                        className="wb-btn-secondary"
                        onClick={() => setConfirmGatePush(null)}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="wb-card">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontWeight: 650 }}>
                    Changed Files ({selectedChangedPaths.length}/{changedCount} staged)
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {changedCount > 0 && (
                      <button
                        type="button"
                        className="wb-btn-secondary"
                        style={{ height: 22, padding: '0 7px', fontSize: 10.5 }}
                        onClick={() =>
                          setUncheckedFiles(
                            selectedChangedPaths.length === changedCount
                              ? Object.fromEntries(allChangedPaths.map((p) => [p, true]))
                              : {},
                          )
                        }
                      >
                        {selectedChangedPaths.length === changedCount ? 'Uncheck All' : 'Select All'}
                      </button>
                    )}
                  </div>
                </div>
                {changedCount === 0 ? (
                  <div style={{ color: 'var(--color-text-secondary)', fontSize: 12 }}>
                    Working tree is clean. All local edits are committed.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    {(diffReport?.files ?? []).map((file) => {
                      const isChecked = !uncheckedFiles[file.path];
                      const isDiffOpen = expandedDiffs[file.path] === true;
                      const diffState = fileDiffs[file.path];
                      return (
                        <div
                          key={file.path}
                          style={{
                            border: '1px solid var(--color-border, #e4e4e7)',
                            borderRadius: 7,
                            overflow: 'hidden',
                          }}
                        >
                          <div className="wb-test-case-row">
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                              <input
                                type="checkbox"
                                checked={isChecked}
                                aria-label={`Stage ${file.path}`}
                                onChange={() =>
                                  setUncheckedFiles((prev) => ({
                                    ...prev,
                                    [file.path]: !prev[file.path],
                                  }))
                                }
                              />
                              <button
                                type="button"
                                className="wb-mono"
                                onClick={() => void handleToggleFileDiff(file.path)}
                                style={{
                                  appearance: 'none',
                                  border: 0,
                                  background: 'transparent',
                                  padding: 0,
                                  fontSize: 11.5,
                                  color: 'inherit',
                                  opacity: isChecked ? 1 : 0.55,
                                  cursor: 'pointer',
                                  textAlign: 'left',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                }}
                                title="Toggle inline git diff"
                              >
                                {file.path}
                              </button>
                              {file.isProtected && <span className="wb-badge wb-badge-warn" style={{ fontSize: 10 }}>Protected</span>}
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                              <span className="wb-mono" style={{ fontSize: 11, color: '#047857' }}>+{file.added}</span>
                              <span className="wb-mono" style={{ fontSize: 11, color: '#be123c' }}>-{file.deleted}</span>
                              <button
                                type="button"
                                className="wb-test-inline-btn"
                                aria-expanded={isDiffOpen}
                                data-testid={`release-diff-btn-${file.path}`}
                                onClick={() => void handleToggleFileDiff(file.path)}
                              >
                                {isDiffOpen ? 'Hide Diff' : 'Diff'}
                              </button>
                              <button
                                type="button"
                                className="wb-test-inline-btn"
                                aria-label={`Open ${file.path}`}
                                onClick={() => handleOpenCode(file.path)}
                              >
                                <GlyphCode mode="raw" size={12} color="inherit" />
                              </button>
                            </div>
                          </div>
                          {isDiffOpen && (
                            <div
                              className="wb-mono"
                              data-testid={`release-inline-diff-${file.path}`}
                              style={{
                                borderTop: '1px solid var(--color-border, #e4e4e7)',
                                background: 'var(--color-background-secondary, #f8f9fa)',
                                padding: '8px 10px',
                                maxHeight: 280,
                                overflow: 'auto',
                                fontSize: 11,
                                lineHeight: 1.5,
                              }}
                            >
                              {diffState?.loading && !diffState.diff ? (
                                <div style={{ color: 'var(--color-text-secondary)' }}>Loading diff…</div>
                              ) : diffState?.error ? (
                                <div style={{ color: '#be123c' }}>{diffState.error}</div>
                              ) : !diffState?.diff.trim() ? (
                                <div style={{ color: 'var(--color-text-secondary)' }}>
                                  No textual diff lines available for this file.
                                </div>
                              ) : (
                                <>
                                  {diffState.diff.split('\n').map((line, idx) => {
                                    const isAdd = line.startsWith('+') && !line.startsWith('+++');
                                    const isDel = line.startsWith('-') && !line.startsWith('---');
                                    const isHunkOrMeta =
                                      line.startsWith('@@') ||
                                      line.startsWith('diff ') ||
                                      line.startsWith('index ') ||
                                      line.startsWith('---') ||
                                      line.startsWith('+++');
                                    return (
                                      <div
                                        key={idx}
                                        style={{
                                          whiteSpace: 'pre',
                                          padding: '0 4px',
                                          borderRadius: 3,
                                          color: isAdd
                                            ? '#047857'
                                            : isDel
                                              ? '#be123c'
                                              : isHunkOrMeta
                                                ? 'var(--color-text-secondary, #71717a)'
                                                : 'var(--color-text-primary, #18181b)',
                                          background: isAdd
                                            ? 'rgba(16, 185, 129, 0.08)'
                                            : isDel
                                              ? 'rgba(244, 63, 94, 0.08)'
                                              : 'transparent',
                                        }}
                                      >
                                        {line || '\u00A0'}
                                      </div>
                                    );
                                  })}
                                  {diffState.truncated && (
                                    <div style={{ marginTop: 6, color: 'var(--color-text-secondary)' }}>
                                      Diff preview truncated — open file in Build → Code to inspect full contents.
                                    </div>
                                  )}
                                </>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="wb-card" data-testid="release-pr-card">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontWeight: 650 }}>Pull Request</span>
                </div>
                {!hasRemote ? (
                  <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', lineHeight: 1.45 }}>
                    Local-only project — connect a GitHub remote repository in the Branch menu to push commits and open Pull Requests.
                  </div>
                ) : branchLabel === 'main' || branchLabel === 'master' ? (
                  <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', lineHeight: 1.45 }}>
                    {`On default branch ${branchLabel} — switch to a feature branch in Branch menu to open a Pull Request`}
                  </div>
                ) : (
                  <>
                    <input
                      className="wb-input"
                      value={prTitle}
                      onChange={(e) => setPrTitle(e.target.value)}
                      placeholder={commitMessage.trim() || `feat: ${branchLabel}`}
                      aria-label="Pull Request title"
                    />
                    <textarea
                      className="wb-input"
                      rows={2}
                      style={{ height: 'auto', padding: '7px 10px', resize: 'vertical' }}
                      value={prBody}
                      onChange={(e) => setPrBody(e.target.value)}
                      placeholder="Summary & verification notes (optional)"
                      aria-label="Pull Request description"
                    />
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="wb-btn-primary"
                        disabled={creatingPr || !isProjectReady}
                        data-testid="release-create-pr-btn"
                        onClick={() => void handleCreatePr()}
                      >
                        {creatingPr ? 'Creating PR…' : 'Create PR'}
                      </button>
                      {createdPrUrl && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                          <a
                            href={createdPrUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="wb-mono"
                            style={{
                              fontSize: 11.5,
                              color: '#047857',
                              textDecoration: 'underline',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {createdPrUrl}
                          </a>
                          <button
                            type="button"
                            className="wb-btn-secondary"
                            style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                            onClick={() => handleCopyUrl(createdPrUrl)}
                          >
                            Copy
                          </button>
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>

              <div className="wb-card">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontWeight: 650 }}>Version Tag</span>
                  <span style={{ fontSize: 11.5, color: 'var(--color-text-secondary)' }}>
                    {overview?.tags.length ? `${overview.tags.length} tags` : 'No tags yet'}
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <input
                    className="wb-input wb-mono"
                    style={{ width: 150, flex: '0 0 auto' }}
                    value={tagName}
                    onChange={(e) => setTagName(e.target.value)}
                    placeholder="v0.1.0"
                  />
                  <input
                    className="wb-input"
                    style={{ flex: '1 1 200px' }}
                    value={tagMessage}
                    onChange={(e) => setTagMessage(e.target.value)}
                    placeholder="Release note (optional)"
                  />
                  <button
                    type="button"
                    className="wb-btn-secondary"
                    disabled={tagging || !isProjectReady || !tagName.trim()}
                    onClick={() => void handleCreateTag()}
                  >
                    {tagging ? 'Tagging…' : repoSlug ? 'Tag & Push' : 'Create Tag'}
                  </button>
                </div>
                {overview && overview.tags.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {overview.tags.slice(0, 8).map((tag) => (
                      <span key={tag} className="wb-badge wb-badge-neutral wb-mono">{tag}</span>
                    ))}
                  </div>
                )}
              </div>

              {shipNotice && (
                <div
                  className={
                    shipNotice.tone === 'ok'
                      ? 'wb-badge wb-badge-ok'
                      : shipNotice.tone === 'danger'
                        ? 'wb-badge wb-badge-danger'
                        : 'wb-badge wb-badge-info'
                  }
                  style={{ padding: '8px 12px', whiteSpace: 'normal' }}
                >
                  {shipNotice.text}
                </div>
              )}
            </>
          )}

          {/* ===== LENS 2: DEPLOYMENTS & LIVE LOGS ===== */}
          {lens === 'deployments' && (
            <>
              <div className="wb-card">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontWeight: 650 }}>Live Endpoint</span>
                    {repoSlug && <span className="wb-badge wb-badge-neutral wb-mono">{repoSlug}</span>}
                  </div>
                  {overview?.pagesUrl ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span className="wb-badge wb-badge-ok">Pages Live</span>
                      <button
                        type="button"
                        className="wb-btn-secondary"
                        style={{ height: 26, fontSize: 11 }}
                        onClick={() => handleCopyUrl(overview.pagesUrl!)}
                      >
                        Copy URL
                      </button>
                      <button
                        type="button"
                        className="wb-btn-primary"
                        style={{ height: 26, fontSize: 11 }}
                        onClick={() => window.open(overview.pagesUrl!, '_blank', 'noopener,noreferrer')}
                      >
                        Open
                      </button>
                    </div>
                  ) : (
                    <span className="wb-badge wb-badge-neutral">No Pages endpoint detected</span>
                  )}
                </div>
                {overview?.pagesUrl && (
                  <div className="wb-mono" style={{ fontSize: 12, color: 'var(--color-text-primary)' }}>
                    {overview.pagesUrl}
                  </div>
                )}
                {overview?.warning && (
                  <div style={{ fontSize: 11.5, color: '#b45309' }}>{overview.warning}</div>
                )}
              </div>

              {/* GitHub Actions Runs */}
              <div className="wb-card">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontWeight: 650 }}>GitHub Actions Deployments</span>
                    <span className="wb-badge wb-badge-neutral wb-mono">{overview?.workflows.length ?? 0} runs</span>
                    {hasActiveWorkflow && (
                      <span className="wb-badge wb-badge-info" style={{ gap: 5 }}>
                        <span className="wb-breathe-dot" style={{ width: 5, height: 5 }} />
                        <span>Auto-polling</span>
                      </span>
                    )}
                  </div>
                </div>

                {loadingOverview && !overview ? (
                  <div style={{ color: 'var(--color-text-secondary)', fontSize: 12 }}>Loading workflow runs…</div>
                ) : (overview?.workflows ?? []).length === 0 ? (
                  <div style={{ color: 'var(--color-text-secondary)', fontSize: 12 }}>
                    No GitHub Actions runs found for this repository. Push changes to trigger CI/CD, or run a custom deploy command below.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {(overview?.workflows ?? []).map((run) => {
                      const isActive = run.status === 'in_progress' || run.status === 'queued';
                      const isFailed = run.conclusion === 'failure' || run.conclusion === 'timed_out';
                      return (
                        <div key={run.id} className="wb-rel-run-row" data-active={streamRunId === run.id ? 'true' : undefined}>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0, flex: '1 1 auto' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                              <span className={runBadgeClass(run)} style={{ gap: 5, fontSize: 10.5 }}>
                                {isActive && <span className="wb-breathe-dot" style={{ width: 5, height: 5 }} />}
                                {runStatusLabel(run)}
                              </span>
                              <span style={{ fontWeight: 600, fontSize: 12 }}>{run.name}</span>
                              <span className="wb-badge wb-badge-neutral wb-mono" style={{ fontSize: 10 }}>
                                #{run.id}
                              </span>
                              <span className="wb-mono" style={{ fontSize: 10.5, color: 'var(--color-text-secondary)' }}>
                                {run.branch} · {formatRelative(run.updatedAt || run.createdAt)}
                              </span>
                            </div>
                            {run.displayTitle && (
                              <span style={{ fontSize: 11.5, color: 'var(--color-text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {run.displayTitle}
                              </span>
                            )}
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                            {isActive && (
                              <button
                                type="button"
                                className="wb-btn-primary"
                                style={{ height: 26, fontSize: 11, padding: '0 9px' }}
                                onClick={() => void startGhStream('gh-run-watch', run)}
                              >
                                Watch Live
                              </button>
                            )}
                            {(isFailed || run.conclusion === 'cancelled') && (
                              <button
                                type="button"
                                className="wb-btn-secondary"
                                style={{ height: 26, fontSize: 11, padding: '0 9px' }}
                                disabled={isStreamingLog}
                                onClick={() => void startGhStream('gh-run-rerun', run)}
                              >
                                Rerun
                              </button>
                            )}
                            {isFailed && (
                              <button
                                type="button"
                                className="wb-btn-secondary"
                                style={{ height: 26, fontSize: 11, padding: '0 9px', color: '#be123c' }}
                                onClick={() => void startGhStream('gh-run-log', run, true)}
                              >
                                Failed Logs
                              </button>
                            )}
                            <button
                              type="button"
                              className="wb-btn-secondary"
                              style={{ height: 26, fontSize: 11, padding: '0 9px' }}
                              onClick={() => void startGhStream('gh-run-log', run, false)}
                            >
                              View Logs
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Real-time Deployment Log Console */}
              <div className="wb-card">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontWeight: 650 }}>Live Deployment Logs</span>
                    {isStreamingLog && (
                      <span className="wb-badge wb-badge-info" style={{ gap: 5 }}>
                        <GlyphLoadingCircle mode="raw" size={12} color="inherit" />
                        <span>Live Stream</span>
                      </span>
                    )}
                    {!isStreamingLog && streamDone && (
                      <span className={streamDone.ok ? 'wb-badge wb-badge-ok' : 'wb-badge wb-badge-danger'}>
                        {streamDone.ok ? `Finished (${streamDone.durationMs}ms)` : `Failed (exit ${streamDone.exitCode})`}
                      </span>
                    )}
                    {streamSource && (
                      <span className="wb-badge wb-badge-neutral wb-mono" style={{ fontSize: 10 }}>
                        {streamSource}
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {streamLabel && (
                      <span className="wb-mono" style={{ fontSize: 11, color: 'var(--color-text-secondary)', maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {streamLabel}
                      </span>
                    )}
                    {isStreamingLog && (
                      <button type="button" className="wb-btn-secondary" style={{ height: 26, fontSize: 11 }} onClick={() => void handleStopStream()}>
                        Stop
                      </button>
                    )}
                    {!isStreamingLog && firstErrorIndex >= 0 && (
                      <button
                        type="button"
                        className="wb-btn-secondary"
                        style={{ height: 26, fontSize: 11, color: '#be123c' }}
                        onClick={scrollToFirstError}
                      >
                        Jump to Error ({errorLinesCount})
                      </button>
                    )}
                    {streamLog && !isStreamingLog && (
                      <button
                        type="button"
                        className="wb-btn-secondary"
                        style={{ height: 26, fontSize: 11 }}
                        onClick={() => {
                          activeStreamIdRef.current = null;
                          setStreamLog('');
                          setStreamDone(null);
                          setStreamLabel('');
                          setStreamSource(null);
                        }}
                      >
                        Clear
                      </button>
                    )}
                    {hasDeployFailure && (
                      <button type="button" className="wb-btn-primary" style={{ height: 26, fontSize: 11 }} onClick={handleSendDeployErrorToAi}>
                        Send Error to AI
                      </button>
                    )}
                  </div>
                </div>
                {!streamLog && !isStreamingLog ? (
                  <div style={{ color: 'var(--color-text-secondary)', fontSize: 12 }}>
                    Select &ldquo;Watch Live&rdquo; or &ldquo;View Logs&rdquo; on any workflow run above, or execute a custom deploy command below to stream real-time logs here.
                  </div>
                ) : (
                  <div ref={logRef} className="wb-mono wb-test-log wb-deploy-log" style={{ maxHeight: 340 }}>
                    {parsedLogLines.length > 0 ? (
                      parsedLogLines.map((line) => (
                        <div
                          key={line.index}
                          className="wb-deploy-log-line"
                          data-severity={line.severity}
                          data-first-error={line.index === firstErrorIndex ? 'true' : undefined}
                        >
                          {line.text || '\u00A0'}
                        </div>
                      ))
                    ) : (
                      <div className="wb-deploy-log-line">Waiting for live deployment log output…</div>
                    )}
                  </div>
                )}
              </div>

              {/* Custom Deploy Command */}
              <div className="wb-card">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontWeight: 650 }}>Custom Deploy Command</span>
                  <span style={{ fontSize: 11.5, color: 'var(--color-text-secondary)' }}>
                    Streams stdout/stderr live into the console above
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input
                    className="wb-input wb-mono"
                    value={deployDraft}
                    onChange={(e) => setDeployDraft(e.target.value)}
                    placeholder="e.g. npm run deploy or gh workflow run deploy.yml"
                  />
                  <button
                    type="button"
                    className="wb-btn-secondary"
                    style={{ flexShrink: 0 }}
                    onClick={() => void saveProfile({ deployCommand: deployDraft.trim() })}
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    className="wb-btn-primary"
                    style={{ flexShrink: 0, gap: 5 }}
                    disabled={isStreamingLog || !deployDraft.trim()}
                    onClick={() => void startCustomDeploy()}
                  >
                    <GlyphPlay mode="raw" size={12} color="inherit" />
                    <span>Run Deploy</span>
                  </button>
                </div>
              </div>

              {/* Recent Commits */}
              <div className="wb-card">
                <span style={{ fontWeight: 650 }}>Recent Commits</span>
                {(overview?.recentCommits ?? []).length === 0 ? (
                  <div style={{ color: 'var(--color-text-secondary)', fontSize: 12 }}>No commits found.</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    {(overview?.recentCommits ?? []).map((commit) => (
                      <div key={commit.sha} className="wb-test-case-row" style={{ border: '1px solid var(--color-border, #e4e4e7)', borderRadius: 7 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                          <span className="wb-badge wb-badge-neutral wb-mono" style={{ fontSize: 10.5 }}>{commit.sha}</span>
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{commit.subject}</span>
                          {commit.refs && <span className="wb-badge wb-badge-info" style={{ fontSize: 10 }}>{commit.refs}</span>}
                        </div>
                        <span style={{ fontSize: 11, color: 'var(--color-text-secondary)', flexShrink: 0 }}>
                          {commit.relativeDate}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}

          {/* ===== LENS 3: DESIGN ASSETS ===== */}
          {lens === 'assets' && (
            <>
              <div className="wb-card">
                <div style={{ fontWeight: 650 }}>Save Current Canvas as Global Design Asset</div>
                <div style={{ fontSize: 11.5, color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
                  Stored independently of individual repository Git history so any project can reuse these screens in Design → Samples.
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input
                    className="wb-input"
                    value={assetTitle}
                    onChange={(e) => setAssetTitle(e.target.value)}
                    placeholder="e.g. Precision Calculator · Design Asset"
                  />
                  <button
                    type="button"
                    className="wb-btn-primary"
                    style={{ flexShrink: 0 }}
                    disabled={savingAsset}
                    onClick={() => void handleSaveAsset()}
                  >
                    {savingAsset ? 'Saving…' : 'Save Asset'}
                  </button>
                </div>
                {assetNotice && (
                  <div className="wb-badge wb-badge-info" style={{ padding: '7px 10px', whiteSpace: 'normal' }}>
                    {assetNotice}
                  </div>
                )}
              </div>

              <div className="wb-card">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontWeight: 650 }}>Saved Design Assets</span>
                    <span className="wb-badge wb-badge-neutral wb-mono">{artifactRecords?.length ?? 0}</span>
                  </div>
                  <button
                    type="button"
                    className="wb-btn-secondary"
                    style={{ height: 26, fontSize: 11 }}
                    onClick={() => {
                      selectLeftNavTab('samples');
                      void setStage('design');
                    }}
                  >
                    Open Samples Library
                  </button>
                </div>

                {artifactError ? (
                  <div style={{ color: '#be123c', fontSize: 12 }}>Unable to read design assets right now.</div>
                ) : artifactRecords === null ? (
                  <div style={{ color: 'var(--color-text-secondary)', fontSize: 12 }}>Loading saved design assets…</div>
                ) : artifactRecords.length === 0 ? (
                  <div style={{ color: 'var(--color-text-secondary)', fontSize: 12 }}>
                    No design assets saved yet. Capture the current canvas above to reuse it across projects.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {artifactRecords.map((asset) => (
                      <div key={asset.id} className="wb-test-env-row">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                          <RailComponentsGlyph size={14} />
                          <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {asset.title}
                          </span>
                          <span className="wb-badge wb-badge-neutral wb-mono" style={{ fontSize: 10 }}>
                            {asset.id.slice(0, 8)}
                          </span>
                          <span style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>
                            {formatRelative(asset.updatedAt)}
                          </span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                          <button
                            type="button"
                            className="wb-btn-secondary"
                            style={{ height: 26, fontSize: 11 }}
                            onClick={() => void handleExportAsset(asset.id)}
                          >
                            Export HTML
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
