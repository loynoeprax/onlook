import { Tooltip } from '@astryxdesign/core/Tooltip';
import { useEffect, useRef, useState } from 'react';
import type {
  BranchSwitchResult,
  CreateGithubRepoRequest,
  CreateGithubRepoResult,
  GitBranchInfo,
  RepoInspectResult,
  WorkspaceCreated,
} from '@studio/events';
import { GlyphBranch, GlyphTips } from '../icons/glyphs.js';
import { toggleTips } from '../tips/store.js';
import { studio } from '../bridge.js';
import { landProject, openCreated } from '../workspace/session.js';
import { refreshProjects } from '../projects/store.js';
import { useWorkspaceStore } from '../workspace/store.js';
import { openSettings, setSettingsArea } from '../settings/settingsDialogStore.js';
import { useWorkbenchStore } from './store.js';
import { RailAiGlyph, RailMoreGlyph, RailRepoPlusGlyph } from './RailGlyphs.js';
import './workbench.css';

async function safeInspectMoreBranches(pathOrUrl: string): Promise<RepoInspectResult> {
  try {
    return await studio().workbenchInspectRepo({ pathOrUrl });
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Failed to inspect repository' };
  }
}

async function safeSwitchMoreBranch(
  workspacePath: string,
  branch: string,
  createIfMissing: boolean,
): Promise<BranchSwitchResult> {
  try {
    return await studio().workbenchSwitchBranch({ workspacePath, branch, createIfMissing });
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Failed to switch branch' };
  }
}

async function safeCreateMoreRepo(req: CreateGithubRepoRequest): Promise<CreateGithubRepoResult> {
  try {
    return await studio().workbenchCreateGithubRepo(req);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Failed to create GitHub repository' };
  }
}

async function safeOpenCreatedRepo(workspace: WorkspaceCreated): Promise<void> {
  try {
    await refreshProjects();
    const opened = await openCreated(workspace);
    if (opened.kind === 'ready') {
      await landProject(opened.workspace);
    }
  } catch {
    // Non-fatal workspace landing failure is logged by session.ts
  }
}

export function ComposerMoreMenu(): React.JSX.Element {
  const workspace = useWorkspaceStore((s) => s.workspace);
  const diffReport = useWorkbenchStore((s) => s.diffReport);
  const refreshDiff = useWorkbenchStore((s) => s.refreshDiff);
  const wbDefaults = useWorkbenchStore((s) => s.defaults);

  const [open, setOpen] = useState(false);
  const [branchExpanded, setBranchExpanded] = useState(false);
  const [newRepoExpanded, setNewRepoExpanded] = useState(false);
  const [repoName, setRepoName] = useState('');
  const [repoVisibility, setRepoVisibility] = useState<'public' | 'private'>(wbDefaults.defaultVisibility);
  const [repoDescription, setRepoDescription] = useState('');
  const [repoBusy, setRepoBusy] = useState(false);
  const [repoError, setRepoError] = useState<string | null>(null);
  const [branchInfo, setBranchInfo] = useState<GitBranchInfo | null>(null);
  const [newBranch, setNewBranch] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [anchorRect, setAnchorRect] = useState<{ right: number; bottom: number } | null>(null);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const currentPathRef = useRef<string | undefined>(workspace?.workspacePath);

  const workspacePath = workspace?.workspacePath;
  const matchingDiff = diffReport && diffReport.workspacePath === workspacePath ? diffReport : null;
  const currentBranch = branchInfo?.current || matchingDiff?.branch || workspace?.branchName || 'local';
  const changedCount = matchingDiff?.files.length ?? branchInfo?.changedCount ?? 0;

  useEffect(() => {
    currentPathRef.current = workspacePath;
    setBranchInfo(null);
    setErrorMsg(null);
    setNewBranch('');
    setBranchExpanded(false);
  }, [workspacePath]);

  useEffect(() => {
    if (!workspacePath) return;
    return studio().onCodeWritten(() => {
      void refreshDiff(workspacePath);
    });
  }, [workspacePath, refreshDiff]);

  useEffect(() => {
    if (!open || !workspacePath) return;
    let active = true;
    const targetPath = workspacePath;
    setErrorMsg(null);
    void refreshDiff(targetPath);
    void safeInspectMoreBranches(targetPath).then((res) => {
      if (active && currentPathRef.current === targetPath && res.ok) {
        setBranchInfo(res.branches);
      }
    });
    return () => {
      active = false;
    };
  }, [open, workspacePath, refreshDiff]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent): void => {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const togglePopover = (): void => {
    if (open) {
      setOpen(false);
      return;
    }
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect) {
      setAnchorRect({
        right: Math.max(12, window.innerWidth - rect.right),
        bottom: Math.max(12, window.innerHeight - rect.top + 8),
      });
    }
    setOpen(true);
  };

  const handleSwitch = async (branch: string, createIfMissing = false): Promise<void> => {
    if (!workspacePath) return;
    const trimmed = branch.trim();
    if (!trimmed) return;
    const targetPath = workspacePath;
    setBusy(true);
    setErrorMsg(null);
    const res = await safeSwitchMoreBranch(targetPath, trimmed, createIfMissing);
    if (currentPathRef.current !== targetPath) {
      setBusy(false);
      return;
    }
    if (!res.ok) {
      setBusy(false);
      setErrorMsg(res.error);
      return;
    }
    setNewBranch('');
    const curWs = useWorkspaceStore.getState().workspace;
    if (curWs && curWs.workspacePath === targetPath) {
      useWorkspaceStore.getState().setWorkspace({ ...curWs, branchName: res.branch });
    }
    const [refreshed] = await Promise.all([
      safeInspectMoreBranches(targetPath),
      refreshDiff(targetPath),
      refreshProjects(),
    ]);
    setBusy(false);
    if (currentPathRef.current === targetPath) {
      if (refreshed.ok) setBranchInfo(refreshed.branches);
      setOpen(false);
    }
  };

  const handleCreateRepo = async (): Promise<void> => {
    const trimmed = repoName.trim();
    if (!trimmed) return;
    setRepoBusy(true);
    setRepoError(null);
    const res = await safeCreateMoreRepo({
      name: trimmed,
      visibility: repoVisibility,
      ...(repoDescription.trim() ? { description: repoDescription.trim() } : {}),
      parentDir: wbDefaults.workspaceRootDir,
      scaffold: wbDefaults.defaultScaffold,
      openInStudio: false,
    });
    if (!res.ok) {
      setRepoBusy(false);
      setRepoError(res.error);
      return;
    }
    setRepoName('');
    setRepoDescription('');
    setNewRepoExpanded(false);
    setRepoBusy(false);
    setOpen(false);
    await safeOpenCreatedRepo(res.workspace);
  };

  const localBranches = branchInfo?.local ?? (currentBranch ? [currentBranch] : ['main']);

  return (
    <span style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}>
      <Tooltip content="More tools" placement="above" isEnabled={!open}>
        <button
          ref={triggerRef}
          type="button"
          className="wb-composer-icon-btn wb-composer-ai-btn"
          data-testid="composer-more-trigger"
          data-open={open ? 'true' : undefined}
          aria-label="More tools"
          aria-expanded={open}
          onClick={togglePopover}
        >
          <RailMoreGlyph size={16} />
          <span className="wb-composer-ai-dot" aria-hidden="true" />
        </button>
      </Tooltip>

      {open && anchorRect && (
        <div
          ref={popoverRef}
          className="wb-composer-more-popover"
          style={{ right: anchorRect.right, bottom: anchorRect.bottom }}
          role="menu"
          aria-label="More composer tools"
        >
          <button
            type="button"
            className="wb-composer-more-row"
            role="menuitem"
            data-testid="composer-more-tips"
            onClick={() => {
              setOpen(false);
              toggleTips('button');
            }}
          >
            <span className="wb-composer-more-icon">
              <GlyphTips mode="raw" size={15} color="inherit" />
            </span>
            <span className="wb-composer-more-label">Prompt Templates</span>
            <span className="wb-composer-more-meta wb-mono">
              {typeof navigator !== 'undefined' && /mac/i.test(navigator.platform) ? '⌘/' : 'Ctrl+/'}
            </span>
          </button>

          <button
            type="button"
            className="wb-composer-more-row"
            role="menuitem"
            data-testid="composer-more-ai"
            onClick={() => {
              setOpen(false);
              openSettings('sidebar');
              setSettingsArea('global');
            }}
          >
            <span className="wb-composer-more-icon" style={{ position: 'relative' }}>
              <RailAiGlyph size={15} />
            </span>
            <span className="wb-composer-more-label">AI Engine &amp; MCP Settings</span>
            <span className="wb-badge wb-badge-ok" style={{ padding: '1px 6px', fontSize: 10 }}>Live</span>
          </button>

          <button
            type="button"
            className="wb-composer-more-row"
            role="menuitem"
            data-testid="composer-more-new-repo"
            onClick={() => {
              const next = !newRepoExpanded;
              setRepoError(null);
              if (next) setRepoVisibility(wbDefaults.defaultVisibility);
              setNewRepoExpanded(next);
            }}
          >
            <span className="wb-composer-more-icon">
              <RailRepoPlusGlyph size={15} />
            </span>
            <span className="wb-composer-more-label">New GitHub Repository</span>
            <span className="wb-composer-more-meta wb-mono">/new-repo</span>
          </button>

          {newRepoExpanded && (
            <div className="wb-composer-more-branch-panel" data-testid="composer-more-new-repo-panel">
              <input
                className="wb-input wb-mono"
                style={{ height: 26, fontSize: 11, padding: '0 7px' }}
                placeholder="repo-name"
                value={repoName}
                disabled={repoBusy}
                onChange={(e) => setRepoName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleCreateRepo();
                }}
              />
              <input
                className="wb-input"
                style={{ height: 26, fontSize: 11, padding: '0 7px' }}
                placeholder="Short description (optional)"
                value={repoDescription}
                disabled={repoBusy}
                onChange={(e) => setRepoDescription(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleCreateRepo();
                }}
              />
              <div style={{ fontSize: 10.5, color: 'var(--color-text-secondary)', fontFamily: 'JetBrains Mono, monospace', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                Target: {wbDefaults.workspaceRootDir}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <div style={{ display: 'inline-flex', gap: 4 }}>
                  {(['public', 'private'] as const).map((vis) => (
                    <button
                      key={vis}
                      type="button"
                      className="wb-composer-more-branch-item"
                      style={{ height: 24, padding: '0 8px', width: 'auto', fontSize: 10.5 }}
                      data-active={repoVisibility === vis ? 'true' : undefined}
                      disabled={repoBusy}
                      onClick={() => setRepoVisibility(vis)}
                    >
                      <span>{vis === 'public' ? 'Public' : 'Private'}</span>
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="wb-btn-primary"
                  style={{ height: 24, padding: '0 10px', fontSize: 11 }}
                  disabled={repoBusy || !repoName.trim()}
                  onClick={() => void handleCreateRepo()}
                >
                  {repoBusy ? 'Creating…' : 'Create & Open'}
                </button>
              </div>
              {repoError && <div style={{ fontSize: 11, color: '#be123c' }}>{repoError}</div>}
            </div>
          )}

          {workspacePath && (
            <>
              <div className="wb-composer-more-div" />
              <button
                type="button"
                className="wb-composer-more-row"
                role="menuitem"
                data-testid="composer-more-branch"
                onClick={() => setBranchExpanded((v) => !v)}
              >
                <span className="wb-composer-more-icon">
                  <GlyphBranch mode="raw" size={15} color="inherit" />
                </span>
                <span className="wb-composer-more-label wb-mono">{currentBranch}</span>
                <span className={changedCount > 0 ? 'wb-badge wb-badge-warn' : 'wb-badge wb-badge-neutral'} style={{ padding: '1px 6px', fontSize: 10 }}>
                  {changedCount > 0 ? `${changedCount} changed` : 'Clean'}
                </span>
              </button>

              {branchExpanded && (
                <div className="wb-composer-more-branch-panel">
                  <div className="wb-composer-more-branch-list">
                    {localBranches.map((br) => (
                      <button
                        key={br}
                        type="button"
                        className="wb-composer-more-branch-item wb-mono"
                        data-active={br === currentBranch ? 'true' : undefined}
                        disabled={busy}
                        onClick={() => void handleSwitch(br)}
                      >
                        <span>{br}</span>
                        {br === currentBranch && <span className="wb-breathe-dot" style={{ width: 5.5, height: 5.5 }} />}
                      </button>
                    ))}
                  </div>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <input
                      className="wb-input wb-mono"
                      style={{ height: 26, fontSize: 11, padding: '0 7px' }}
                      placeholder="New branch…"
                      value={newBranch}
                      disabled={busy}
                      onChange={(e) => setNewBranch(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void handleSwitch(newBranch, true);
                      }}
                    />
                    <button
                      type="button"
                      className="wb-btn-secondary"
                      style={{ height: 26, padding: '0 8px', fontSize: 11 }}
                      disabled={busy || !newBranch.trim()}
                      onClick={() => void handleSwitch(newBranch, true)}
                    >
                      Create
                    </button>
                  </div>
                  {errorMsg && <div style={{ fontSize: 11, color: '#be123c' }}>{errorMsg}</div>}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </span>
  );
}
