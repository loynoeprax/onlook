import { useEffect, useRef, useState } from 'react';
import type {
  CreateGithubRepoRequest,
  CreateGithubRepoResult,
  DesignWritePolicy,
  GhCliStatusResult,
  RepoImportCustomRequest,
  RepoImportCustomResult,
  RepoInspectResult,
  RepoInspectResultOk,
  WorkspaceCreated,
} from '@studio/events';
import { Dialog } from '../overlay/Dialog.js';
import { studio } from '../bridge.js';
import { startBlankCreate } from '../create/store.js';
import { landProject, openCreated } from '../workspace/session.js';
import { refreshProjects } from '../projects/store.js';
import { useWorkbenchStore } from './store.js';
import './workbench.css';

type ImportSourceTab = 'local' | 'git-url' | 'new-github' | 'blank';

async function safeInspectRepository(pathOrUrl: string): Promise<RepoInspectResult> {
  try {
    return await studio().workbenchInspectRepo({ pathOrUrl });
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Failed to inspect repository' };
  }
}

async function safePickLocalFolder(): Promise<
  | { ok: true; canceled: boolean; folderPath?: string }
  | { ok: false; error: string }
> {
  try {
    const picked = await studio().pickFolder({
      title: 'Select Local Repository',
      buttonLabel: 'Select Folder',
    });
    const folderPath = picked.folder?.path;
    return {
      ok: true,
      canceled: Boolean(picked.canceled),
      ...(folderPath ? { folderPath } : {}),
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Failed to open folder picker' };
  }
}

async function safeCreateNewGithubRepo(req: CreateGithubRepoRequest): Promise<CreateGithubRepoResult> {
  try {
    return await studio().workbenchCreateGithubRepo(req);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Failed to create GitHub repository' };
  }
}

async function safeCheckGhCli(): Promise<GhCliStatusResult | null> {
  try {
    return await studio().workbenchCheckGh();
  } catch {
    return null;
  }
}

async function safeImportCustomRepo(req: RepoImportCustomRequest): Promise<RepoImportCustomResult> {
  try {
    return await studio().workbenchImportRepo(req);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Failed to import repository' };
  }
}

async function safeOpenImportedWorkspace(
  workspace: WorkspaceCreated,
  onImported?: (ws: WorkspaceCreated) => void,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await refreshProjects();
    const opened = await openCreated(workspace);
    if (opened.kind === 'ready') {
      onImported?.(opened.workspace);
      await landProject(opened.workspace);
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Failed to open imported workspace' };
  }
}

export function RepoImportModal({
  onImported,
}: {
  onImported?: (workspace: WorkspaceCreated) => void;
}): React.JSX.Element {
  const isOpen = useWorkbenchStore((s) => s.importModalOpen);
  const initialTab = useWorkbenchStore((s) => s.importModalInitialTab);
  const closeImportModal = useWorkbenchStore((s) => s.closeImportModal);

  const [tab, setTab] = useState<ImportSourceTab>(initialTab);
  const [pathOrUrl, setPathOrUrl] = useState('');
  const [cloneDir, setCloneDir] = useState('~/Projects');
  const [inspecting, setInspecting] = useState(false);
  const [inspected, setInspected] = useState<RepoInspectResultOk | null>(null);
  const [inspectError, setInspectError] = useState<string | null>(null);

  const [branch, setBranch] = useState('main');
  const [mode, setMode] = useState<'in-place' | 'worktree'>('in-place');
  const [displayName, setDisplayName] = useState('');
  const [devCommand, setDevCommand] = useState('');
  const [verifyCommand, setVerifyCommand] = useState('pnpm tsc --noEmit');
  const [designSpecPath, setDesignSpecPath] = useState('');
  const [policy, setPolicy] = useState<DesignWritePolicy>('sandbox');
  const [newRepoName, setNewRepoName] = useState('');
  const [newRepoVisibility, setNewRepoVisibility] = useState<'public' | 'private'>('public');
  const [newRepoDescription, setNewRepoDescription] = useState('');
  const [newRepoScaffold, setNewRepoScaffold] = useState<'web-starter' | 'empty'>('web-starter');
  const [importing, setImporting] = useState(false);
  const [ghStatus, setGhStatus] = useState<GhCliStatusResult | null>(null);
  const [checkingGh, setCheckingGh] = useState(false);
  const [copiedGhCmd, setCopiedGhCmd] = useState(false);
  const copyResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const wasOpenRef = useRef(false);

  useEffect(
    () => () => {
      if (copyResetTimerRef.current !== null) {
        clearTimeout(copyResetTimerRef.current);
        copyResetTimerRef.current = null;
      }
    },
    [],
  );

  useEffect(() => {
    if (!isOpen || tab !== 'new-github') return;
    let cancelled = false;
    setCheckingGh(true);
    void safeCheckGhCli().then((res) => {
      if (cancelled) return;
      setCheckingGh(false);
      if (res) setGhStatus(res);
    });
    return () => {
      cancelled = true;
    };
  }, [isOpen, tab]);

  const handleRecheckGh = async (): Promise<void> => {
    setCheckingGh(true);
    const res = await safeCheckGhCli();
    setCheckingGh(false);
    if (res) setGhStatus(res);
  };

  useEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false;
      return;
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      setTab(initialTab);
      setPathOrUrl('');
      setInspected(null);
      setInspecting(false);
      setImporting(false);
      setBranch('main');
      setMode('in-place');
      setDisplayName('');
      setDevCommand('');
      setVerifyCommand('pnpm tsc --noEmit');
      setDesignSpecPath('');
      setPolicy('sandbox');
      setNewRepoName('');
      setNewRepoDescription('');
      setInspectError(null);
      return;
    }
    setTab(initialTab);
    setInspectError(null);
  }, [isOpen, initialTab]);

  const handleInspect = async (target?: string): Promise<void> => {
    const query = (target ?? pathOrUrl).trim();
    if (!query) return;
    setInspecting(true);
    setInspectError(null);
    const res = await safeInspectRepository(query);
    setInspecting(false);
    if (!res.ok) {
      setInspected(null);
      setInspectError(res.error);
      return;
    }
    setInspected(res);
    setBranch(res.branches.current || 'main');
    setDisplayName(res.repoName);
    if (res.suggestedDevCommand) setDevCommand(res.suggestedDevCommand);
    if (res.suggestedVerifyCommand) setVerifyCommand(res.suggestedVerifyCommand);
    if (res.detectedDesignSpec) setDesignSpecPath(res.detectedDesignSpec);
    setPolicy(res.isGitRepo ? 'sandbox' : 'free');
  };

  const handleBrowseFolder = async (): Promise<void> => {
    const picked = await safePickLocalFolder();
    if (!picked.ok) {
      setInspectError(picked.error);
      return;
    }
    if (picked.canceled || !picked.folderPath) return;
    setPathOrUrl(picked.folderPath);
    await handleInspect(picked.folderPath);
  };

  const handleConfirmImport = async (): Promise<void> => {
    if (tab === 'blank') {
      closeImportModal();
      startBlankCreate('projects', (workspace: WorkspaceCreated) => {
        void openCreated(workspace).then(async (opened) => {
          if (opened.kind === 'ready') {
            onImported?.(opened.workspace);
            await landProject(opened.workspace);
          }
        });
      });
      return;
    }

    if (tab === 'new-github') {
      const trimmedName = newRepoName.trim();
      if (!trimmedName) {
        setInspectError('Please enter a repository name.');
        return;
      }
      setImporting(true);
      setInspectError(null);
      const res = await safeCreateNewGithubRepo({
        name: trimmedName,
        visibility: newRepoVisibility,
        ...(newRepoDescription.trim() ? { description: newRepoDescription.trim() } : {}),
        ...(cloneDir.trim() ? { parentDir: cloneDir.trim() } : {}),
        scaffold: newRepoScaffold,
        openInStudio: false,
      });
      if (!res.ok) {
        setImporting(false);
        setInspectError(res.error);
        return;
      }
      setNewRepoName('');
      setNewRepoDescription('');
      setImporting(false);
      closeImportModal();
      await safeOpenImportedWorkspace(res.workspace, onImported);
      return;
    }

    setImporting(true);
    setInspectError(null);
    const res = await safeImportCustomRepo({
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
      setImporting(false);
      setInspectError(res.error);
      return;
    }
    setImporting(false);
    closeImportModal();
    await safeOpenImportedWorkspace(res.workspace, onImported);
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
      aria-label="Import Repository or New Project"
      data-testid="workbench-import-modal"
    >
      {isOpen && (
        <div className="wb-modal-shell">
          <div className="wb-modal-head">
            <div>
              <div style={{ fontSize: 14, fontWeight: 650 }}>Import Repository / New Project</div>
              <div style={{ fontSize: 11.5, color: 'var(--color-text-secondary)', marginTop: 2 }}>
                Mount a local repo, clone via Git, bind a branch, and configure code-protection guardrails.
              </div>
            </div>
            <button type="button" className="wb-btn-secondary" onClick={closeImportModal}>
              Close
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
                ['local', 'Local Repository'],
                ['git-url', 'GitHub / Git Remote'],
                ['new-github', 'New GitHub Repo'],
                ['blank', 'Blank Interactive Demo'],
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
                <div style={{ fontWeight: 600 }}>Create Blank Interactive Demo</div>
                <div style={{ color: 'var(--color-text-secondary)', lineHeight: 1.55 }}>
                  Initialize a standalone React + Vite sandbox with a live dev server on the SeaOtter canvas without touching any existing repository.
                </div>
              </div>
            ) : tab === 'new-github' ? (
              <>
                {ghStatus !== null && (!ghStatus.installed || !ghStatus.authenticated) && (
                  <div
                    data-testid="gh-cli-preflight-banner"
                    style={{
                      padding: '10px 12px',
                      borderRadius: 8,
                      border: '1px solid rgba(180, 83, 9, 0.28)',
                      background: '#fffbeb',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 7,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                      <span style={{ fontWeight: 650, fontSize: 12, color: '#92400e' }}>
                        GitHub CLI (gh) setup required
                      </span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <button
                          type="button"
                          className="wb-btn-secondary"
                          style={{ height: 24, padding: '0 8px', fontSize: 11, background: '#ffffff' }}
                          onClick={() => {
                            const cmd = ghStatus.installed ? ghStatus.loginCommand : ghStatus.installCommand;
                            void navigator.clipboard?.writeText(cmd);
                            setCopiedGhCmd(true);
                            if (copyResetTimerRef.current !== null) clearTimeout(copyResetTimerRef.current);
                            copyResetTimerRef.current = setTimeout(() => {
                              copyResetTimerRef.current = null;
                              setCopiedGhCmd(false);
                            }, 1800);
                          }}
                        >
                          {copiedGhCmd ? 'Copied' : 'Copy'}
                        </button>
                        <button
                          type="button"
                          className="wb-btn-primary"
                          style={{ height: 24, padding: '0 9px', fontSize: 11 }}
                          disabled={checkingGh}
                          onClick={() => void handleRecheckGh()}
                        >
                          {checkingGh ? 'Checking…' : 'Re-check'}
                        </button>
                      </div>
                    </div>
                    <div style={{ fontSize: 11.5, color: '#78350f', lineHeight: 1.45 }}>
                      {ghStatus.installed
                        ? ghStatus.detail || 'Sign in to GitHub CLI in Terminal so SeaOtter can create and push your repository:'
                        : 'Install GitHub CLI in Terminal so SeaOtter can create and push your remote repository:'}
                    </div>
                    <code
                      className="wb-mono"
                      style={{
                        padding: '6px 8px',
                        borderRadius: 6,
                        border: '1px solid rgba(180, 83, 9, 0.2)',
                        background: '#ffffff',
                        color: '#18181b',
                        fontSize: 11,
                        overflowX: 'auto',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {ghStatus.installed ? ghStatus.loginCommand : ghStatus.installCommand}
                    </code>
                  </div>
                )}

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 160px', gap: 12 }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <label htmlFor="wb-imp-repo-name" style={{ fontWeight: 600 }}>Repository Name</label>
                    <input
                      id="wb-imp-repo-name"
                      className="wb-input wb-mono"
                      value={newRepoName}
                      onChange={(e) => setNewRepoName(e.target.value)}
                      placeholder="e.g. my-new-app"
                    />
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <label htmlFor="wb-imp-repo-vis" style={{ fontWeight: 600 }}>Visibility</label>
                    <select
                      id="wb-imp-repo-vis"
                      className="wb-select"
                      value={newRepoVisibility}
                      onChange={(e) => setNewRepoVisibility(e.target.value as 'public' | 'private')}
                    >
                      <option value="public">Public</option>
                      <option value="private">Private</option>
                    </select>
                  </div>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <label htmlFor="wb-imp-repo-desc" style={{ fontWeight: 600 }}>Description (optional)</label>
                  <input
                    id="wb-imp-repo-desc"
                    className="wb-input"
                    value={newRepoDescription}
                    onChange={(e) => setNewRepoDescription(e.target.value)}
                    placeholder="Short summary of the repository"
                  />
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <label htmlFor="wb-imp-parent-dir" style={{ fontWeight: 600 }}>Local Parent Directory</label>
                    <input
                      id="wb-imp-parent-dir"
                      className="wb-input wb-mono"
                      value={cloneDir}
                      onChange={(e) => setCloneDir(e.target.value)}
                    />
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <label htmlFor="wb-imp-scaffold" style={{ fontWeight: 600 }}>Starter Template</label>
                    <select
                      id="wb-imp-scaffold"
                      className="wb-select"
                      value={newRepoScaffold}
                      onChange={(e) => setNewRepoScaffold(e.target.value as 'web-starter' | 'empty')}
                    >
                      <option value="web-starter">Interactive Web Starter (runnable locally)</option>
                      <option value="empty">Empty Repository (README + .gitignore)</option>
                    </select>
                  </div>
                </div>

                <div className="wb-card" style={{ padding: '10px 12px' }}>
                  <div style={{ fontSize: 11.5, color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
                    Creates the remote repository via your authenticated <span className="wb-mono">gh</span> CLI, initializes branch <span className="wb-mono">main</span>, pushes the initial commit, and opens it directly in SeaOtter. You can also type <span className="wb-mono">/new-repo name</span> in Project Chat.
                  </div>
                </div>
              </>
            ) : (
              <>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <label htmlFor="wb-imp-path-url" style={{ fontWeight: 600 }}>
                    {tab === 'local' ? 'Local Repository Path' : 'Git / GitHub Repository URL'}
                  </label>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input
                      id="wb-imp-path-url"
                      className="wb-input wb-mono"
                      value={pathOrUrl}
                      onChange={(e) => setPathOrUrl(e.target.value)}
                      placeholder={tab === 'local' ? '~/Projects/my-app' : 'https://github.com/owner/repo.git'}
                    />
                    {tab === 'local' && (
                      <button type="button" className="wb-btn-secondary" onClick={() => void handleBrowseFolder()}>
                        Browse
                      </button>
                    )}
                    <button
                      type="button"
                      className="wb-btn-secondary"
                      disabled={inspecting}
                      onClick={() => void handleInspect()}
                    >
                      {inspecting ? 'Inspecting…' : 'Detect Branches'}
                    </button>
                  </div>
                  {inspected && (
                    <div style={{ fontSize: 11.5, color: '#047857' }}>
                      Detected {inspected.repoName} (current branch: {inspected.branches.current}, {inspected.branches.local.length} local branches)
                    </div>
                  )}
                </div>

                {tab === 'git-url' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <label htmlFor="wb-imp-clone-dir" style={{ fontWeight: 600 }}>Clone Target Directory</label>
                    <input
                      id="wb-imp-clone-dir"
                      className="wb-input wb-mono"
                      value={cloneDir}
                      onChange={(e) => setCloneDir(e.target.value)}
                    />
                  </div>
                )}

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <label htmlFor="wb-imp-branch" style={{ fontWeight: 600 }}>Bound Branch</label>
                    <select id="wb-imp-branch" className="wb-select wb-mono" value={branch} onChange={(e) => setBranch(e.target.value)}>
                      {branchOptions.map((item) => (
                        <option key={item} value={item}>
                          {item}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <label htmlFor="wb-imp-mode" style={{ fontWeight: 600 }}>Workspace Mode</label>
                    <select
                      id="wb-imp-mode"
                      className="wb-select"
                      value={mode}
                      onChange={(e) => setMode(e.target.value as 'in-place' | 'worktree')}
                    >
                      <option value="in-place">In-Place Branch (switch main / any branch directly)</option>
                      <option value="worktree">Isolated Worktree Sandbox (separate copy)</option>
                    </select>
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <label htmlFor="wb-imp-policy" style={{ fontWeight: 600 }}>Code Protection Policy</label>
                    <select
                      id="wb-imp-policy"
                      className="wb-select"
                      value={policy}
                      onChange={(e) => setPolicy(e.target.value as DesignWritePolicy)}
                    >
                      <option value="sandbox">Sandbox Preview Isolation (Recommended: never overwrite existing pages)</option>
                      <option value="targeted">Targeted Edits (modify selected components only)</option>
                      <option value="free">Free Rewrite (best for blank projects)</option>
                    </select>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <label htmlFor="wb-imp-display-name" style={{ fontWeight: 600 }}>Project Display Name</label>
                    <input
                      id="wb-imp-display-name"
                      className="wb-input"
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder="Defaults to folder name"
                    />
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <label htmlFor="wb-imp-dev-cmd" style={{ fontWeight: 600 }}>Dev Server Command</label>
                    <input
                      id="wb-imp-dev-cmd"
                      className="wb-input wb-mono"
                      value={devCommand}
                      onChange={(e) => setDevCommand(e.target.value)}
                      placeholder="pnpm dev"
                    />
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <label htmlFor="wb-imp-verify-cmd" style={{ fontWeight: 600 }}>Verification Command (Test Stage)</label>
                    <input
                      id="wb-imp-verify-cmd"
                      className="wb-input wb-mono"
                      value={verifyCommand}
                      onChange={(e) => setVerifyCommand(e.target.value)}
                      placeholder="pnpm tsc --noEmit"
                    />
                  </div>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <label htmlFor="wb-imp-design-spec" style={{ fontWeight: 600 }}>Design System Spec (auto-injected into AI chat)</label>
                  <input
                    id="wb-imp-design-spec"
                    className="wb-input wb-mono"
                    value={designSpecPath}
                    onChange={(e) => setDesignSpecPath(e.target.value)}
                    placeholder="DESIGN.md or .stitch/DESIGN.md (optional)"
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
              Auto-snapshots before every AI prompt are enabled on import
            </span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="wb-btn-secondary" onClick={closeImportModal}>
                Cancel
              </button>
              <button
                type="button"
                className="wb-btn-primary"
                disabled={importing}
                onClick={() => void handleConfirmImport()}
              >
                {importing
                  ? tab === 'new-github' ? 'Creating…' : 'Importing…'
                  : tab === 'blank'
                    ? 'Create Blank Demo'
                    : tab === 'new-github'
                      ? 'Create & Open'
                      : 'Import & Open'}
              </button>
            </div>
          </div>
        </div>
      )}
    </Dialog>
  );
}
