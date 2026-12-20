import { useEffect, useMemo, useState } from 'react';
import type { ToolCallView, TouchedFileView } from '@studio/events';
import { submitChatPrompt } from '../chat/submitRegistry.js';
import { useServerStore } from '../server/store.js';
import { useWorkspaceStore } from '../workspace/store.js';
import { GlyphUndo } from '../icons/glyphs.js';
import { useWorkbenchStore } from './store.js';
import { useProductionStore } from './productionStore.js';
import { formatBuildStepTitle } from './projectTabsSummary.js';
import './workbench.css';

const EMPTY_TOOL_CALLS: readonly ToolCallView[] = [];
const EMPTY_TOUCHED_FILES: readonly TouchedFileView[] = [];

type FeedFilter = 'all' | 'writes' | 'errors';

interface MergedFileEntry {
  path: string;
  statusLabel: string;
  tone: 'ok' | 'info' | 'warn' | 'danger' | 'neutral';
  additions: number;
  deletions: number;
  isProtected: boolean;
}

function formatDuration(ms?: number): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${Math.round(s % 60)}s`;
}

function formatTokens(tokens?: { input: number; output: number; total?: number }): string {
  if (!tokens) return '';
  const total = tokens.total ?? tokens.input + tokens.output;
  if (total <= 0) return '';
  if (total >= 1_000_000) return `${(total / 1_000_000).toFixed(1)}M tok`;
  if (total >= 1000) return `${(total / 1000).toFixed(1)}k tok`;
  return `${total} tok`;
}

function compactDisplayPath(filePath: string, maxLen = 36): string {
  if (filePath.length <= maxLen) return filePath;
  const parts = filePath.split('/');
  const base = parts[parts.length - 1] ?? filePath;
  if (parts.length <= 2 || base.length >= maxLen - 4) return filePath;
  const head = parts[0] === '' ? `/${parts[1] ?? ''}` : (parts[0] ?? '');
  return `${head}/…/${base}`;
}

function harnessDisplayName(harnessId?: string): string {
  if (harnessId === 'antigravity') return 'Antigravity';
  if (harnessId === 'codex') return 'Codex';
  if (harnessId === 'claude') return 'Claude';
  return 'AI Producer';
}

function isWriteCall(call: ToolCallView): boolean {
  if (call.fileActivity && call.fileActivity !== 'unchanged' && call.fileActivity !== 'outside-project') {
    return true;
  }
  const n = call.name.toLowerCase();
  return n.includes('write') || n.includes('edit') || n.includes('patch') || n.includes('delete') || n.includes('create');
}

function isErrorCall(call: ToolCallView): boolean {
  return call.status === 'failed' || call.displayStatus === 'failed' || Boolean(call.errorMessage);
}

function dotToneForCall(call: ToolCallView): 'running' | 'ok' | 'danger' | 'warn' | 'idle' {
  if (call.displayStatus === 'awaiting_approval' || call.permission) return 'warn';
  if (isErrorCall(call)) return 'danger';
  if (call.status === 'in_progress' || call.status === 'pending' || call.displayStatus === 'in_progress') return 'running';
  if (call.status === 'completed' || call.displayStatus === 'completed') return 'ok';
  return 'idle';
}

export function BuildProductionCockpit({
  onOpenFile,
}: {
  onOpenFile: (path: string) => void;
}): React.JSX.Element {
  const prod = useProductionStore();
  const wsPath = useWorkspaceStore((s) => s.workspace?.workspacePath);
  const profilePath = useWorkbenchStore((s) => s.profile?.workspacePath);
  const workspacePath = wsPath ?? profilePath ?? null;
  const diffReport = useWorkbenchStore((s) => s.diffReport);
  const checkpoints = useWorkbenchStore((s) => s.checkpoints);
  const revertCheckpoint = useWorkbenchStore((s) => s.revertCheckpoint);
  const servers = useServerStore((s) => s.entries);

  const isCurrentWorkspace = Boolean(workspacePath) && prod.workspacePath === workspacePath;
  const isStreaming = isCurrentWorkspace && prod.isStreaming;
  const toolCalls = isCurrentWorkspace ? prod.toolCalls : EMPTY_TOOL_CALLS;
  const touchedFiles = isCurrentWorkspace ? prod.touchedFiles : EMPTY_TOUCHED_FILES;
  const awaitingApproval = isCurrentWorkspace ? prod.awaitingApproval : EMPTY_TOOL_CALLS;
  const turnPhase = isCurrentWorkspace ? prod.turnPhase : undefined;
  const latestThinking = isCurrentWorkspace ? prod.latestThinking : undefined;
  const latestTokens = isCurrentWorkspace ? prod.latestTokens : undefined;
  const harnessId = isCurrentWorkspace ? prod.harnessId : undefined;
  const diffFiles =
    diffReport && (!workspacePath || diffReport.workspacePath === workspacePath)
      ? diffReport.files
      : [];

  const [filter, setFilter] = useState<FeedFilter>('all');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [restoreNotice, setRestoreNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!isStreaming) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [isStreaming]);

  useEffect(() => {
    if (!workspacePath) return;
    void useWorkbenchStore.getState().refreshCheckpoints(workspacePath);
  }, [workspacePath, isStreaming]);

  const elapsedMs =
    isStreaming && typeof prod.turnStartedAt === 'number'
      ? Math.max(0, nowMs - prod.turnStartedAt)
      : isCurrentWorkspace
        ? prod.latestDurationMs
        : undefined;

  const liveServer = servers.find((s) => s.status === 'running' || s.ports.some((p) => p.measured === 'live'));
  const livePort = liveServer?.ports.find((p) => p.measured === 'live')?.port ?? liveServer?.port;

  const stats = useMemo(() => {
    let completed = 0;
    let failed = 0;
    let running = 0;
    for (const c of toolCalls) {
      if (isErrorCall(c)) failed += 1;
      else if (c.status === 'in_progress' || c.status === 'pending' || c.displayStatus === 'in_progress') running += 1;
      else completed += 1;
    }
    return { total: toolCalls.length, completed, failed, running };
  }, [toolCalls]);

  const mergedFiles = useMemo<MergedFileEntry[]>(() => {
    const map = new Map<string, MergedFileEntry>();
    for (const f of diffFiles) {
      map.set(f.path, {
        path: f.path,
        statusLabel: f.status === 'blocked' ? 'Blocked' : f.status === 'warning' ? 'Protected' : 'Changed',
        tone: f.status === 'blocked' || f.status === 'warning' ? 'danger' : 'neutral',
        additions: f.added,
        deletions: f.deleted,
        isProtected: f.isProtected,
      });
    }
    for (const tf of touchedFiles) {
      const existing = map.get(tf.path);
      const label =
        tf.status === 'editing'
          ? 'Editing…'
          : tf.status === 'created'
            ? 'Created'
            : tf.status === 'deleted'
              ? 'Deleted'
              : tf.status === 'failed' || tf.status === 'denied'
                ? 'Failed'
                : 'Edited';
      const tone: MergedFileEntry['tone'] =
        tf.status === 'editing'
          ? 'info'
          : tf.status === 'created'
            ? 'ok'
            : tf.status === 'failed' || tf.status === 'denied' || tf.status === 'deleted'
              ? 'danger'
              : 'neutral';
      map.set(tf.path, {
        path: tf.path,
        statusLabel: label,
        tone: existing?.isProtected ? 'danger' : tone,
        additions: tf.additions ?? existing?.additions ?? 0,
        deletions: tf.deletions ?? existing?.deletions ?? 0,
        isProtected: existing?.isProtected ?? false,
      });
    }
    return Array.from(map.values());
  }, [diffFiles, touchedFiles]);

  const totals = useMemo(() => {
    let add = 0;
    let del = 0;
    for (const f of mergedFiles) {
      add += f.additions;
      del += f.deletions;
    }
    return { add, del };
  }, [mergedFiles]);

  const visibleCalls = useMemo(() => {
    const ordered = [...toolCalls].reverse();
    if (filter === 'writes') return ordered.filter(isWriteCall);
    if (filter === 'errors') return ordered.filter(isErrorCall);
    return ordered;
  }, [toolCalls, filter]);

  const producerStatus = awaitingApproval.length > 0
    ? { label: `Awaiting approval (${awaitingApproval.length})`, tone: 'warn' as const }
    : isStreaming
      ? { label: turnPhase === 'compacting' ? 'Compacting' : 'Producing', tone: 'live' as const }
      : stats.failed > 0 && toolCalls.length > 0
        ? { label: `Done (${stats.failed} error${stats.failed > 1 ? 's' : ''})`, tone: 'warn' as const }
        : toolCalls.length > 0
          ? { label: 'Completed', tone: 'ok' as const }
          : { label: 'Ready', tone: 'idle' as const };

  return (
    <div className="wb-prod-shell" data-testid="build-production-cockpit">
      {/* Live AI Telemetry Strip */}
      <div className="wb-prod-strip">
        <div className="wb-prod-kpi">
          <span className="wb-prod-kpi-label">Producer</span>
          <div className="wb-prod-kpi-value">
            {producerStatus.tone === 'live' ? (
              <span className="wb-breathe-dot" style={{ width: 6.5, height: 6.5 }} aria-hidden="true" />
            ) : (
              <span
                className="wb-stage-dot"
                style={{
                  width: 6.5,
                  height: 6.5,
                  background:
                    producerStatus.tone === 'ok'
                      ? '#059669'
                      : producerStatus.tone === 'warn'
                        ? '#d97706'
                        : '#a1a1aa',
                }}
              />
            )}
            <span>{harnessDisplayName(harnessId)}</span>
          </div>
          <span className="wb-prod-kpi-sub wb-mono">
            {producerStatus.label}
            {elapsedMs ? ` · ${formatDuration(elapsedMs)}` : ''}
          </span>
        </div>

        <div className="wb-prod-kpi">
          <span className="wb-prod-kpi-label">Steps</span>
          <div className="wb-prod-kpi-value wb-mono">
            <span>{stats.total}</span>
            {stats.running > 0 && <span className="wb-badge wb-badge-info">{stats.running} active</span>}
            {stats.failed > 0 && <span className="wb-badge wb-badge-danger">{stats.failed} failed</span>}
          </div>
          <span className="wb-prod-kpi-sub wb-mono">
            {stats.completed} ok{isStreaming ? ' · counting tokens…' : formatTokens(latestTokens) ? ` · ${formatTokens(latestTokens)}` : ''}
          </span>
        </div>

        <div className="wb-prod-kpi">
          <span className="wb-prod-kpi-label">Artifacts</span>
          <div className="wb-prod-kpi-value wb-mono">
            <span>{mergedFiles.length} file{mergedFiles.length === 1 ? '' : 's'}</span>
          </div>
          <span className="wb-prod-kpi-sub wb-mono">
            <span style={{ color: '#047857' }}>+{totals.add}</span>
            {' / '}
            <span style={{ color: totals.del > 0 ? '#be123c' : 'inherit' }}>-{totals.del}</span>
          </span>
        </div>

        <div className="wb-prod-kpi">
          <span className="wb-prod-kpi-label">Runtime &amp; Guard</span>
          <div className="wb-prod-kpi-value wb-mono">
            <span>{livePort ? `Live :${livePort}` : 'Stopped'}</span>
          </div>
          <span className="wb-prod-kpi-sub">
            {diffReport?.hasRisk ? (
              <span style={{ color: '#be123c', fontWeight: 600 }}>Diff Risk</span>
            ) : (
              <span>Guard clean</span>
            )}
          </span>
        </div>
      </div>

      {/* Main 2-Column Production Workspace */}
      <div className="wb-prod-grid">
        {/* Left: Live AI Production Feed */}
        <section className="wb-prod-card">
          <div className="wb-prod-card-head">
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <span className="wb-prod-card-title">Production Feed</span>
              {isStreaming && <span className="wb-breathe-dot" style={{ width: 6, height: 6 }} />}
            </div>
            <div className="wb-prod-filters">
              {(['all', 'writes', 'errors'] as const).map((key) => (
                <button
                  key={key}
                  type="button"
                  className="wb-prod-filter-btn"
                  data-active={filter === key ? 'true' : undefined}
                  onClick={() => setFilter(key)}
                >
                  {key === 'all' ? 'All' : key === 'writes' ? 'Writes' : `Errors${stats.failed > 0 ? ` (${stats.failed})` : ''}`}
                </button>
              ))}
            </div>
          </div>

          <div className="wb-prod-feed">
            {isStreaming && latestThinking && (
              <div className="wb-prod-thinking">
                <span className="wb-breathe-dot" style={{ width: 5.5, height: 5.5, marginTop: 5 }} />
                <span>{latestThinking.slice(0, 220)}{latestThinking.length > 220 ? '…' : ''}</span>
              </div>
            )}

            {visibleCalls.length === 0 ? (
              <div className="wb-prod-empty">
                <div style={{ fontWeight: 600, color: 'var(--color-text-primary)' }}>
                  {filter === 'all' ? 'No AI production activity yet' : `No ${filter} recorded in this session`}
                </div>
                <div>
                  {filter === 'all'
                    ? 'Send a task in Project Chat to watch live file edits, checks, and runtime actions here.'
                    : 'Switch filter back to All to view every step.'}
                </div>
              </div>
            ) : (
              visibleCalls.map((call) => {
                const tone = dotToneForCall(call);
                return (
                  <div key={call.toolCallId} className="wb-prod-step-row" data-tone={tone}>
                    <div className="wb-prod-step-top">
                      <div className="wb-prod-step-main">
                        {tone === 'running' ? (
                          <span className="wb-breathe-dot" style={{ width: 6, height: 6 }} />
                        ) : (
                          <span className="wb-prod-step-dot" data-tone={tone} />
                        )}
                        <span className="wb-prod-step-title">{formatBuildStepTitle(call.title || call.name)}</span>
                      </div>
                      <div className="wb-prod-step-meta wb-mono">
                        {typeof call.additions === 'number' || typeof call.deletions === 'number' ? (
                          <span>
                            <span style={{ color: '#047857' }}>+{call.additions ?? 0}</span>
                            {' / '}
                            <span style={{ color: (call.deletions ?? 0) > 0 ? '#be123c' : 'inherit' }}>-{call.deletions ?? 0}</span>
                          </span>
                        ) : null}
                        {call.durationMs ? <span>{formatDuration(call.durationMs)}</span> : null}
                      </div>
                    </div>
                    {call.target && (
                      <div className="wb-prod-step-target wb-mono" title={call.target}>
                        {compactDisplayPath(formatBuildStepTitle(call.target), 76)}
                      </div>
                    )}
                    {call.errorMessage && (
                      <div className="wb-prod-step-err">
                        <span>{call.errorMessage.slice(0, 260)}</span>
                        <button
                          type="button"
                          className="wb-btn-danger"
                          style={{ height: 22, padding: '0 8px', fontSize: 10.5, flexShrink: 0 }}
                          onClick={() =>
                            void submitChatPrompt({
                              text: `Step "${call.title || call.name}" failed:\n\n\`\`\`\n${call.errorMessage?.slice(0, 1200) ?? ''}\n\`\`\`\n\nDiagnose and fix it cleanly.`,
                            })
                          }
                        >
                          Send to AI
                        </button>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </section>

        {/* Right: Produced Files & Snapshots */}
        <div className="wb-prod-side">
          <section className="wb-prod-card">
            <div className="wb-prod-card-head">
              <span className="wb-prod-card-title">Produced Files ({mergedFiles.length})</span>
              <span className="wb-prod-card-hint">Click to inspect code</span>
            </div>
            <div className="wb-prod-list">
              {mergedFiles.length === 0 ? (
                <div className="wb-prod-empty-compact">Working tree clean — no modified files yet.</div>
              ) : (
                mergedFiles.map((file) => (
                  <button
                    key={file.path}
                    type="button"
                    className="wb-prod-file-row"
                    onClick={() => onOpenFile(file.path)}
                  >
                    <div className="wb-prod-file-main">
                      <span className="wb-prod-file-path wb-mono" title={file.path}>
                        {compactDisplayPath(file.path, 34)}
                      </span>
                      <span className={`wb-badge wb-badge-${file.tone}`} style={{ padding: '1px 6px', fontSize: 10 }}>
                        {file.statusLabel}
                      </span>
                    </div>
                    <span className="wb-prod-file-stat wb-mono">
                      <span style={{ color: '#047857' }}>+{file.additions}</span>
                      {' '}
                      <span style={{ color: file.deletions > 0 ? '#be123c' : 'var(--color-text-disabled)' }}>-{file.deletions}</span>
                    </span>
                  </button>
                ))
              )}
            </div>
          </section>

          <section className="wb-prod-card">
            <div className="wb-prod-card-head">
              <span className="wb-prod-card-title">Snapshots ({checkpoints.length})</span>
            </div>
            <div className="wb-prod-list">
              {checkpoints.length === 0 ? (
                <div className="wb-prod-empty-compact">Save a snapshot from the toolbar before large edits.</div>
              ) : (
                checkpoints.slice(0, 6).map((cp) => (
                  <div key={cp.id} className="wb-prod-cp-row">
                    <div style={{ minWidth: 0 }}>
                      <div className="wb-prod-cp-label">{cp.label}</div>
                      <div className="wb-prod-cp-meta wb-mono">
                        {cp.ref.slice(0, 8)} · {new Date(cp.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="wb-icon-btn"
                      aria-label={`Restore ${cp.label}`}
                      onClick={async () => {
                        const res = await revertCheckpoint(cp.id);
                        setRestoreNotice(res.ok ? `Restored ${cp.ref.slice(0, 8)}` : res.error ?? 'Restore failed');
                      }}
                    >
                      <GlyphUndo mode="raw" size={14} color="inherit" />
                    </button>
                  </div>
                ))
              )}
              {restoreNotice && <div style={{ padding: '6px 12px', fontSize: 11, color: '#047857' }}>{restoreNotice}</div>}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
