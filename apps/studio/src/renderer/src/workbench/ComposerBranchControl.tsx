import { useEffect, useRef, useState } from 'react';
import type { GitBranchInfo } from '@studio/events';
import { studio } from '../bridge.js';
import { useWorkspaceStore } from '../workspace/store.js';
import { useWorkbenchStore } from './store.js';
import './workbench.css';

export function ComposerBranchControl(): React.JSX.Element | null {
  const workspace = useWorkspaceStore((s) => s.workspace);
  const diffReport = useWorkbenchStore((s) => s.diffReport);
  const refreshDiff = useWorkbenchStore((s) => s.refreshDiff);
  const openSettingsModal = useWorkbenchStore((s) => s.openSettingsModal);

  const [open, setOpen] = useState(false);
  const [branchInfo, setBranchInfo] = useState<GitBranchInfo | null>(null);
  const [newBranch, setNewBranch] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [anchorRect, setAnchorRect] = useState<{ right: number; bottom: number } | null>(null);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const workspacePath = workspace?.workspacePath;
  const currentBranch = branchInfo?.current || diffReport?.branch || workspace?.branchName || 'local';
  const changedCount = diffReport?.files.length ?? branchInfo?.changedCount ?? 0;

  useEffect(() => {
    if (!workspacePath) return;
    return studio().onCodeWritten(() => {
      void refreshDiff(workspacePath);
    });
  }, [workspacePath, refreshDiff]);

  useEffect(() => {
    if (!open || !workspacePath) return;
    setErrorMsg(null);
    void refreshDiff(workspacePath);
    void studio()
      .workbenchInspectRepo({ pathOrUrl: workspacePath })
      .then((res) => {
        if (res.ok) setBranchInfo(res.branches);
      })
      .catch(() => {});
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

  if (!workspacePath) return null;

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
    const trimmed = branch.trim();
    if (!trimmed) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await studio().workbenchSwitchBranch({
        workspacePath,
        branch: trimmed,
        createIfMissing,
      });
      if (!res.ok) {
        setErrorMsg(res.error);
      } else {
        setNewBranch('');
        const refreshed = await studio().workbenchInspectRepo({ pathOrUrl: workspacePath });
        if (refreshed.ok) setBranchInfo(refreshed.branches);
        await refreshDiff(workspacePath);
        setOpen(false);
      }
    } finally {
      setBusy(false);
    }
  };

  const localBranches = branchInfo?.local ?? (currentBranch ? [currentBranch] : ['main']);

  return (
    <div className="wb-composer-branch-bar">
      <button
        ref={triggerRef}
        type="button"
        className="wb-composer-branch-btn"
        data-testid="composer-branch-trigger"
        data-open={open ? 'true' : undefined}
        onClick={togglePopover}
        title={`Code branch: ${currentBranch} (click to switch or manage)`}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, flex: '1 1 auto' }}>
          <svg
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{ flexShrink: 0, opacity: 0.78 }}
            aria-hidden="true"
          >
            <line x1="6" y1="3" x2="6" y2="15" />
            <circle cx="18" cy="6" r="3" />
            <circle cx="6" cy="18" r="3" />
            <path d="M18 9a9 9 0 0 1-9 9" />
          </svg>
          <span className="wb-composer-branch-name wb-mono">{currentBranch}</span>
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
          <span className={changedCount > 0 ? 'wb-badge wb-badge-warn' : 'wb-badge wb-badge-ok'} style={{ padding: '1px 6px', fontSize: 10 }}>
            {changedCount > 0 ? `${changedCount} changed` : 'Clean'}
          </span>
          <svg
            width="11"
            height="11"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{ flexShrink: 0, opacity: 0.65 }}
            aria-hidden="true"
          >
            <path d="m18 15-6-6-6 6" />
          </svg>
        </span>
      </button>

      {open && anchorRect && (
        <div
          ref={popoverRef}
          className="wb-branch-popover"
          data-testid="composer-branch-popover"
          style={{ right: anchorRect.right, bottom: anchorRect.bottom }}
          role="dialog"
          aria-label="Code Branch Manager"
        >
          <div className="wb-branch-pop-head">
            <span style={{ fontWeight: 600 }}>Code Branch</span>
            <span className={changedCount > 0 ? 'wb-badge wb-badge-warn' : 'wb-badge wb-badge-ok'}>
              {changedCount > 0 ? `${changedCount} changed` : 'Clean'}
            </span>
          </div>

          <div className="wb-branch-pop-list">
            {localBranches.map((branch) => {
              const isCurrent = branch === currentBranch;
              return (
                <button
                  key={branch}
                  type="button"
                  className="wb-branch-pop-item"
                  data-active={isCurrent ? 'true' : undefined}
                  disabled={busy || isCurrent}
                  onClick={() => void handleSwitch(branch, false)}
                >
                  <span className="wb-mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {branch}
                  </span>
                  {isCurrent && (
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }} aria-hidden="true">
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                  )}
                </button>
              );
            })}
          </div>

          <div className="wb-branch-pop-create">
            <input
              className="wb-input wb-mono"
              style={{ height: 28, fontSize: 11.5 }}
              placeholder="New branch name…"
              value={newBranch}
              onChange={(e) => setNewBranch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && newBranch.trim()) void handleSwitch(newBranch, true);
              }}
            />
            <button
              type="button"
              className="wb-btn-primary"
              style={{ height: 28, padding: '0 9px', fontSize: 11.5 }}
              disabled={busy || !newBranch.trim()}
              onClick={() => void handleSwitch(newBranch, true)}
            >
              Create
            </button>
          </div>

          {errorMsg && (
            <div className="wb-badge wb-badge-danger" style={{ whiteSpace: 'normal', padding: '5px 8px' }}>
              {errorMsg}
            </div>
          )}

          <div className="wb-branch-pop-foot">
            <button
              type="button"
              className="wb-foot-btn"
              style={{ height: 26, fontSize: 11.5 }}
              onClick={() => {
                setOpen(false);
                openSettingsModal('project');
              }}
            >
              <span>Branch, Guard & Snapshots…</span>
              <span aria-hidden="true">→</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
