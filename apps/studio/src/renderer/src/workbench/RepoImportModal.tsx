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
import { landProject, openProject } from '../workspace/session.js';
import { refreshProjects } from '../projects/store.js';
import { openSettings, setSettingsArea } from '../settings/settingsDialogStore.js';
import { useWorkbenchStore } from './store.js';
import './workbench.css';

type ImportSourceTab = 'local' | 'git-url' | 'new-github' | 'blank';

const MODE_LABEL: Record<'in-place' | 'worktree', string> = {
  'in-place': 'In-Place',
  worktree: 'Worktree',
};

const POLICY_LABEL: Record<DesignWritePolicy, string> = {
  sandbox: 'Sandbox',
  targeted: 'Targeted',
  free: 'Free',
};

const SCAFFOLD_LABEL: Record<'web-starter' | 'empty', string> = {
  'web-starter': 'Web Starter',
  empty: 'Empty Repo',
};

async function safeInspectRepository(pathOrUrl: string): Promise<RepoInspectResult> {
  try {
    return await studio().workbenchInspectRepo({ pathOrUrl });
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Failed to inspect repository' };
  }
}

async function safePickLocalFolder(title = 'Select Local Repository'): Promise<
  | { ok: true; canceled: boolean; folderPath?: string }
  | { ok: false; error: string }
> {
  try {
    const picked = await studio().pickFolder({
      title,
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

async function safeRenameProject(workspacePath: string, name: string): Promise<{ ok: boolean; name?: string }> {
  try {
    return await studio().rename({ target: 'project', workspacePath, name });
  } catch {
    return { ok: false };
  }
}

async function safeCreateBlankWorkspace(): Promise<
  | { ok: true; workspace: WorkspaceCreated }
  | { ok: false; canceled?: boolean; error: string }
> {
  try {
    const result = await studio().workspaceCreateBlank({ entryPoint: 'projects', openInNewTab: true });
    if (!result.ok) {
      return {
        ok: false,
        canceled: result.canceled,
        error: result.explanation ?? result.detail ?? 'Failed to create blank demo project.',
      };
    }
    return { ok: true, workspace: result.workspace };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Failed to create blank demo project.',
    };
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
    const opened = await openProject(workspace.workspacePath);
    if (opened.kind === 'failed') {
      return {
        ok: false,
        error:
          opened.reason === 'at-limit'
            ? 'Maximum 9 open project tabs reached. Close an open project tab from the Projects sidebar or File → Close Tab, then try again.'
            : 'Failed to open imported workspace.',
      };
    }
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
  const defaults = useWorkbenchStore((s) => s.defaults);

  const [tab, setTab] = useState<ImportSourceTab>(initialTab);
  const [pathOrUrl, setPathOrUrl] = useState('');
  const [cloneDir, setCloneDir] = useState(defaults.workspaceRootDir);
  const [inspecting, setInspecting] = useState(false);
  const [inspected, setInspected] = useState<RepoInspectResultOk | null>(null);
  const [inspectError, setInspectError] = useState<string | null>(null);

  const [branch, setBranch] = useState('');
  const [mode, setMode] = useState<'in-place' | 'worktree'>(defaults.defaultWorkspaceMode);
  const [displayName, setDisplayName] = useState('');
  const [devCommand, setDevCommand] = useState('');
  const [verifyCommand, setVerifyCommand] = useState('');
  const [designSpecPath, setDesignSpecPath] = useState('');
  const [policy, setPolicy] = useState<DesignWritePolicy>(defaults.defaultWritePolicy);
  const [newRepoName, setNewRepoName] = useState('');
  const [blankName, setBlankName] = useState('');
  const [pendingBlankWorkspace, setPendingBlankWorkspace] = useState<WorkspaceCreated | null>(null);
  const [newRepoVisibility, setNewRepoVisibility] = useState<'public' | 'private'>(defaults.defaultVisibility);
  const [newRepoDescription, setNewRepoDescription] = useState('');
  const [newRepoScaffold, setNewRepoScaffold] = useState<'web-starter' | 'empty'>(defaults.defaultScaffold);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [importing, setImporting] = useState(false);
  const [ghStatus, setGhStatus] = useState<GhCliStatusResult | null>(null);
  const [checkingGh, setCheckingGh] = useState(false);
  const [copiedGhCmd, setCopiedGhCmd] = useState(false);
  const copyResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastInspectedRef = useRef('');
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
      lastInspectedRef.current = '';
      setTab(initialTab);
      setPathOrUrl('');
      setCloneDir(defaults.workspaceRootDir);
      setInspected(null);
      setInspecting(false);
      setImporting(false);
      setBranch('');
      setMode(defaults.defaultWorkspaceMode);
      setDisplayName('');
      setDevCommand('');
      setVerifyCommand('');
      setDesignSpecPath('');
      setPolicy(defaults.defaultWritePolicy);
      setNewRepoName('');
      setBlankName('');
      setPendingBlankWorkspace(null);
      setNewRepoVisibility(defaults.defaultVisibility);
      setNewRepoDescription('');
      setNewRepoScaffold(defaults.defaultScaffold);
      setShowAdvanced(false);
      setInspectError(null);
      return;
    }
    setTab(initialTab);
    setPendingBlankWorkspace(null);
    setShowAdvanced(false);
    setInspectError(null);
  }, [isOpen, initialTab, defaults]);

  const openGlobalDefaults = (): void => {
    closeImportModal();
    openSettings('sidebar');
    setSettingsArea('global');
  };

  const handleInspect = async (target?: string): Promise<void> => {
    const query = (target ?? pathOrUrl).trim();
    if (!query || query === lastInspectedRef.current) return;
    lastInspectedRef.current = query;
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
    setDisplayName((prev) => prev || res.repoName);
    if (res.suggestedDevCommand) setDevCommand((prev) => prev || res.suggestedDevCommand || '');
    if (res.suggestedVerifyCommand) setVerifyCommand((prev) => prev || res.suggestedVerifyCommand || '');
    if (res.detectedDesignSpec) setDesignSpecPath((prev) => prev || res.detectedDesignSpec || '');
  };

  const handleBrowseFolder = async (): Promise<void> => {
    const picked = await safePickLocalFolder('Select Local Repository');
    if (!picked.ok) {
      setInspectError(picked.error);
      return;
    }
    if (picked.canceled || !picked.folderPath) return;
    setPathOrUrl(picked.folderPath);
    lastInspectedRef.current = '';
    await handleInspect(picked.folderPath);
  };

  const handleBrowseParentDir = async (): Promise<void> => {
    const picked = await safePickLocalFolder('Select Parent Workspace Directory');
    if (!picked.ok) {
      setInspectError(picked.error);
      return;
    }
    if (picked.canceled || !picked.folderPath) return;
    setCloneDir(picked.folderPath);
  };

  const handleConfirmImport = async (): Promise<void> => {
    if (importing) return;
    if (tab === 'blank') {
      const requestedName = blankName.trim();
      setImporting(true);
      setInspectError(null);
      let workspace = pendingBlankWorkspace;
      if (workspace === null) {
        const result = await safeCreateBlankWorkspace();
        if (!result.ok) {
          setImporting(false);
          if (!result.canceled) {
            setInspectError(result.error);
          }
          return;
        }
        workspace = result.workspace;
      }
      if (requestedName) {
        const renamed = await safeRenameProject(workspace.workspacePath, requestedName);
        if (!renamed.ok) {
          setPendingBlankWorkspace(workspace);
          setImporting(false);
          setInspectError(
            `Project was created as "${workspace.displayName ?? workspace.workspaceName}", but renaming to "${requestedName}" failed. Retry rename or continue with the default name.`,
          );
          return;
        }
      }
      // `openInNewTab: true` already opened and focused the new tab in main; calling
      // `onImported` here would load the same workspace into the caller's tab too (ONL-2222).
      await refreshProjects().catch(() => undefined);
      setPendingBlankWorkspace(null);
      setBlankName('');
      setImporting(false);
      closeImportModal();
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
      const openRes = await safeOpenImportedWorkspace(res.workspace, onImported);
      setImporting(false);
      if (!openRes.ok) {
        setInspectError(openRes.error);
        return;
      }
      setNewRepoName('');
      setBlankName('');
      setNewRepoDescription('');
      closeImportModal();
      return;
    }

    const trimmedTarget = pathOrUrl.trim();
    if (!trimmedTarget) {
      setInspectError(tab === 'local' ? 'Please select or enter a local folder path.' : 'Please enter a repository URL.');
      return;
    }

    setImporting(true);
    setInspectError(null);
    const res = await safeImportCustomRepo({
      source: tab === 'git-url' ? 'git-url' : 'local',
      pathOrUrl: trimmedTarget,
      ...(tab === 'git-url' && cloneDir.trim() ? { cloneDir: cloneDir.trim() } : {}),
      branch: branch.trim(),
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
    const openRes = await safeOpenImportedWorkspace(res.workspace, onImported);
    setImporting(false);
    if (!openRes.ok) {
      setInspectError(openRes.error);
      return;
    }
    closeImportModal();
  };

  const canSubmit =
    !importing &&
    (tab === 'blank'
      ? pendingBlankWorkspace === null || blankName.trim().length > 0
      : tab === 'new-github'
        ? newRepoName.trim().length > 0
        : pathOrUrl.trim().length > 0);

  const handleContinueWithDefaultBlankName = (): void => {
    if (!pendingBlankWorkspace) return;
    void refreshProjects().catch(() => undefined);
    setPendingBlankWorkspace(null);
    setBlankName('');
    setInspectError(null);
    closeImportModal();
  };

  const branchOptions = inspected
    ? Array.from(new Set([inspected.branches.current, ...inspected.branches.local].filter(Boolean)))
    : [];

  const summaryText =
    tab === 'new-github'
      ? `Creates ${newRepoVisibility} ${SCAFFOLD_LABEL[newRepoScaffold]} repo in ${cloneDir.trim() || defaults.workspaceRootDir}`
      : tab === 'git-url'
        ? `Clones into ${cloneDir.trim() || defaults.workspaceRootDir} · ${MODE_LABEL[mode]} · ${POLICY_LABEL[policy]}`
        : `Using defaults: ${MODE_LABEL[mode]} · ${POLICY_LABEL[policy]}`;

  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) closeImportModal();
      }}
      purpose="form"
      width="min(560px, 90vw)"
      maxHeight="86vh"
      padding={0}
      aria-label="Open or Create Project"
      data-testid="workbench-import-modal"
    >
      {isOpen && (
        <div className="wb-modal-shell" style={{ height: 'min(520px, 86vh)' }}>
          <div className="wb-modal-head">
            <div>
              <div style={{ fontSize: 14, fontWeight: 650 }}>Open or Create Project</div>
              <div style={{ fontSize: 11.5, color: 'var(--color-text-secondary)', marginTop: 2 }}>
                Shared defaults live once in Global Settings — only enter what changes here.
              </div>
            </div>
            <button
              type="button"
              className="wb-icon-btn"
              onClick={closeImportModal}
              aria-label="Close"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M18 6 6 18" />
                <path d="m6 6 12 12" />
              </svg>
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
                ['local', 'Local Folder'],
                ['git-url', 'Git Remote'],
                ['new-github', 'New GitHub Repo'],
                ['blank', 'Blank Demo'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                data-testid={`import-tab-${key}`}
                onClick={() => {
                  setTab(key);
                  setPendingBlankWorkspace(null);
                  setShowAdvanced(false);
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
                  whiteSpace: 'nowrap',
                }}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="wb-modal-body" style={{ gap: 14 }}>
            {tab === 'blank' ? (
              <div className="wb-card" style={{ padding: 14, gap: 10 }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div style={{ fontWeight: 600 }}>Blank Interactive Demo</div>
                  <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
                    Initialize a standalone web sandbox with a live dev server on the SeaOtter canvas without touching any existing repository.
                  </div>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <label htmlFor="wb-imp-blank-name" style={{ fontWeight: 600, fontSize: 12 }}>
                    Project Name <span style={{ fontWeight: 400, color: 'var(--color-text-secondary)' }}>(optional)</span>
                  </label>
                  <input
                    id="wb-imp-blank-name"
                    data-testid="import-blank-name"
                    className="wb-input"
                    value={blankName}
                    onChange={(e) => setBlankName(e.target.value)}
                    placeholder="Leave blank for a random name"
                    disabled={importing}
                  />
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

                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <label htmlFor="wb-imp-repo-name" style={{ fontWeight: 600 }}>Repository Name</label>
                  <input
                    id="wb-imp-repo-name"
                    className="wb-input wb-mono"
                    autoFocus
                    value={newRepoName}
                    onChange={(e) => setNewRepoName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && canSubmit) void handleConfirmImport();
                    }}
                    placeholder="e.g. my-new-app"
                  />
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <label htmlFor="wb-imp-repo-desc" style={{ fontWeight: 600 }}>
                    Description <span style={{ fontWeight: 400, color: 'var(--color-text-secondary)' }}>(optional)</span>
                  </label>
                  <input
                    id="wb-imp-repo-desc"
                    className="wb-input"
                    value={newRepoDescription}
                    onChange={(e) => setNewRepoDescription(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && canSubmit) void handleConfirmImport();
                    }}
                    placeholder="Short summary of the repository"
                  />
                </div>

                <div
                  data-testid="import-defaults-summary"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    padding: '8px 10px',
                    borderRadius: 8,
                    background: 'var(--color-background-secondary, #f4f4f5)',
                    fontSize: 11.5,
                    color: 'var(--color-text-secondary)',
                  }}
                >
                  <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {summaryText}
                  </span>
                  <button
                    type="button"
                    onClick={openGlobalDefaults}
                    style={{
                      appearance: 'none',
                      border: 0,
                      background: 'transparent',
                      color: 'var(--color-text-primary, #18181b)',
                      fontWeight: 600,
                      fontSize: 11.5,
                      padding: 0,
                      cursor: 'pointer',
                      flexShrink: 0,
                      textDecoration: 'underline',
                      textUnderlineOffset: 2,
                    }}
                  >
                    Edit defaults
                  </button>
                </div>

                <div>
                  <button
                    type="button"
                    data-testid="import-advanced-toggle"
                    onClick={() => setShowAdvanced((v) => !v)}
                    style={{
                      appearance: 'none',
                      border: 0,
                      background: 'transparent',
                      color: 'var(--color-text-secondary)',
                      fontSize: 11.5,
                      fontWeight: 550,
                      padding: '2px 0',
                      cursor: 'pointer',
                    }}
                  >
                    {showAdvanced ? '▾ Hide overrides' : '▸ Override defaults'}
                  </button>

                  {showAdvanced && (
                    <div
                      style={{
                        marginTop: 8,
                        padding: 12,
                        borderRadius: 8,
                        border: '1px solid var(--color-border, #e4e4e7)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 10,
                      }}
                    >
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <label htmlFor="wb-imp-repo-vis" style={{ fontWeight: 600, fontSize: 11.5 }}>Visibility</label>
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
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <label htmlFor="wb-imp-scaffold" style={{ fontWeight: 600, fontSize: 11.5 }}>Starter Template</label>
                          <select
                            id="wb-imp-scaffold"
                            className="wb-select"
                            value={newRepoScaffold}
                            onChange={(e) => setNewRepoScaffold(e.target.value as 'web-starter' | 'empty')}
                          >
                            <option value="web-starter">Interactive Web Starter</option>
                            <option value="empty">Empty Repository</option>
                          </select>
                        </div>
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <label htmlFor="wb-imp-parent-dir" style={{ fontWeight: 600, fontSize: 11.5 }}>Local Parent Directory</label>
                        <div style={{ display: 'flex', gap: 8 }}>
                          <input
                            id="wb-imp-parent-dir"
                            className="wb-input wb-mono"
                            value={cloneDir}
                            onChange={(e) => setCloneDir(e.target.value)}
                          />
                          <button type="button" className="wb-btn-secondary" onClick={() => void handleBrowseParentDir()}>
                            Browse
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </>
            ) : (
              <>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <label htmlFor="wb-imp-path-url" style={{ fontWeight: 600 }}>
                    {tab === 'local' ? 'Local Folder' : 'Repository URL'}
                  </label>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input
                      id="wb-imp-path-url"
                      className="wb-input wb-mono"
                      autoFocus
                      value={pathOrUrl}
                      onChange={(e) => setPathOrUrl(e.target.value)}
                      onBlur={() => {
                        if (tab === 'local' && pathOrUrl.trim()) {
                          void handleInspect();
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && canSubmit) void handleConfirmImport();
                      }}
                      placeholder={tab === 'local' ? '~/Projects/my-app' : 'https://github.com/owner/repo.git'}
                    />
                    {tab === 'local' && (
                      <button type="button" className="wb-btn-secondary" onClick={() => void handleBrowseFolder()}>
                        Browse
                      </button>
                    )}
                  </div>
                  {inspecting && (
                    <div style={{ fontSize: 11.5, color: 'var(--color-text-secondary)' }}>
                      Inspecting folder…
                    </div>
                  )}
                  {!inspecting && inspected && (
                    <div style={{ fontSize: 11.5, color: '#047857' }}>
                      Detected <span className="wb-mono">{inspected.repoName}</span> · branch <span className="wb-mono">{inspected.branches.current}</span>
                      {inspected.suggestedDevCommand ? ` · ${inspected.suggestedDevCommand}` : ''}
                    </div>
                  )}
                </div>

                <div
                  data-testid="import-defaults-summary"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    padding: '8px 10px',
                    borderRadius: 8,
                    background: 'var(--color-background-secondary, #f4f4f5)',
                    fontSize: 11.5,
                    color: 'var(--color-text-secondary)',
                  }}
                >
                  <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {summaryText}
                  </span>
                  <button
                    type="button"
                    onClick={openGlobalDefaults}
                    style={{
                      appearance: 'none',
                      border: 0,
                      background: 'transparent',
                      color: 'var(--color-text-primary, #18181b)',
                      fontWeight: 600,
                      fontSize: 11.5,
                      padding: 0,
                      cursor: 'pointer',
                      flexShrink: 0,
                      textDecoration: 'underline',
                      textUnderlineOffset: 2,
                    }}
                  >
                    Edit defaults
                  </button>
                </div>

                <div>
                  <button
                    type="button"
                    data-testid="import-advanced-toggle"
                    onClick={() => setShowAdvanced((v) => !v)}
                    style={{
                      appearance: 'none',
                      border: 0,
                      background: 'transparent',
                      color: 'var(--color-text-secondary)',
                      fontSize: 11.5,
                      fontWeight: 550,
                      padding: '2px 0',
                      cursor: 'pointer',
                    }}
                  >
                    {showAdvanced ? '▾ Hide advanced overrides' : '▸ Advanced overrides'}
                  </button>

                  {showAdvanced && (
                    <div
                      style={{
                        marginTop: 8,
                        padding: 12,
                        borderRadius: 8,
                        border: '1px solid var(--color-border, #e4e4e7)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 10,
                      }}
                    >
                      {tab === 'git-url' && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <label htmlFor="wb-imp-clone-dir" style={{ fontWeight: 600, fontSize: 11.5 }}>Clone Parent Directory</label>
                          <div style={{ display: 'flex', gap: 8 }}>
                            <input
                              id="wb-imp-clone-dir"
                              className="wb-input wb-mono"
                              value={cloneDir}
                              onChange={(e) => setCloneDir(e.target.value)}
                            />
                            <button type="button" className="wb-btn-secondary" onClick={() => void handleBrowseParentDir()}>
                              Browse
                            </button>
                          </div>
                        </div>
                      )}

                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <label htmlFor="wb-imp-branch" style={{ fontWeight: 600, fontSize: 11.5 }}>Branch Override</label>
                          {tab === 'local' && branchOptions.length > 0 ? (
                            <select
                              id="wb-imp-branch"
                              className="wb-select wb-mono"
                              value={branch}
                              onChange={(e) => setBranch(e.target.value)}
                            >
                              <option value="">Auto-detect ({inspected?.branches.current})</option>
                              {branchOptions.map((item) => (
                                <option key={item} value={item}>
                                  {item}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <input
                              id="wb-imp-branch"
                              className="wb-input wb-mono"
                              value={branch}
                              onChange={(e) => setBranch(e.target.value)}
                              placeholder="Auto-detect default branch"
                            />
                          )}
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <label htmlFor="wb-imp-mode" style={{ fontWeight: 600, fontSize: 11.5 }}>Workspace Mode</label>
                          <select
                            id="wb-imp-mode"
                            className="wb-select"
                            value={mode}
                            onChange={(e) => setMode(e.target.value as 'in-place' | 'worktree')}
                          >
                            <option value="in-place">In-Place Branch</option>
                            <option value="worktree">Isolated Worktree</option>
                          </select>
                        </div>
                      </div>

                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <label htmlFor="wb-imp-policy" style={{ fontWeight: 600, fontSize: 11.5 }}>Code Protection Policy</label>
                          <select
                            id="wb-imp-policy"
                            className="wb-select"
                            value={policy}
                            onChange={(e) => setPolicy(e.target.value as DesignWritePolicy)}
                          >
                            <option value="sandbox">Sandbox Isolation</option>
                            <option value="targeted">Targeted Edits</option>
                            <option value="free">Free Rewrite</option>
                          </select>
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <label htmlFor="wb-imp-display-name" style={{ fontWeight: 600, fontSize: 11.5 }}>Display Name</label>
                          <input
                            id="wb-imp-display-name"
                            className="wb-input"
                            value={displayName}
                            onChange={(e) => setDisplayName(e.target.value)}
                            placeholder="Defaults to folder name"
                          />
                        </div>
                      </div>

                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <label htmlFor="wb-imp-dev-cmd" style={{ fontWeight: 600, fontSize: 11.5 }}>Dev Server Command</label>
                          <input
                            id="wb-imp-dev-cmd"
                            className="wb-input wb-mono"
                            value={devCommand}
                            onChange={(e) => setDevCommand(e.target.value)}
                            placeholder="Auto-detect"
                          />
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <label htmlFor="wb-imp-verify-cmd" style={{ fontWeight: 600, fontSize: 11.5 }}>Verification Command</label>
                          <input
                            id="wb-imp-verify-cmd"
                            className="wb-input wb-mono"
                            value={verifyCommand}
                            onChange={(e) => setVerifyCommand(e.target.value)}
                            placeholder="Auto-detect"
                          />
                        </div>
                      </div>

                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <label htmlFor="wb-imp-design-spec" style={{ fontWeight: 600, fontSize: 11.5 }}>Design System Spec</label>
                        <input
                          id="wb-imp-design-spec"
                          className="wb-input wb-mono"
                          value={designSpecPath}
                          onChange={(e) => setDesignSpecPath(e.target.value)}
                          placeholder="Auto-detect DESIGN.md"
                        />
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}

            {inspectError && (
              <div className="wb-badge wb-badge-danger" style={{ padding: '8px 10px', whiteSpace: 'normal' }}>
                {inspectError}
              </div>
            )}
          </div>

          <div className="wb-modal-foot" style={{ justifyContent: 'flex-end' }}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" className="wb-btn-secondary" onClick={closeImportModal}>
                Cancel
              </button>
              {tab === 'blank' && pendingBlankWorkspace !== null && (
                <button
                  type="button"
                  className="wb-btn-secondary"
                  data-testid="import-blank-continue-default"
                  disabled={importing}
                  onClick={handleContinueWithDefaultBlankName}
                >
                  {`Continue with "${pendingBlankWorkspace.displayName ?? pendingBlankWorkspace.workspaceName}"`}
                </button>
              )}
              <button
                type="button"
                className="wb-btn-primary"
                disabled={!canSubmit}
                onClick={() => void handleConfirmImport()}
              >
                {importing
                  ? tab === 'blank' && pendingBlankWorkspace !== null
                    ? 'Retrying…'
                    : tab === 'new-github' || tab === 'blank' ? 'Creating…' : 'Opening…'
                  : tab === 'blank'
                    ? pendingBlankWorkspace !== null
                      ? 'Retry Rename'
                      : 'Create Blank Demo'
                    : tab === 'new-github'
                      ? 'Create & Open'
                      : tab === 'git-url'
                        ? 'Clone & Open'
                        : 'Open Folder'}
              </button>
            </div>
          </div>
        </div>
      )}
    </Dialog>
  );
}
