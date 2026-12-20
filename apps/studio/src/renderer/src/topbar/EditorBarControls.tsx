import { useEffect, useMemo } from 'react';
import type { ChromeSlots, TabStatus } from '@studio/events';
import { pillStateOf } from '@studio/git-ui/derive';
import type { GitDropdownOption } from '@studio/git-ui';

import { canSubmitPrompt, subscribeToAgent, useAgentStore, type AgentUiState } from '../agent/store.js';
import { isRailHidden, useCanvasStore } from '../canvas/store.js';
import {
  actionFor,
  isNoPrOption,
  isReadyOption,
  pickFor,
  promptKeyFor,
  type GitClickResult,
} from '../git-status/press.js';
import { noteBrowserOpen, noteNoActionPress, queuedActionFor, takeBackFor, useGitStatusStore } from '../git-status/store.js';
import { t } from '@studio/i18n';
import { abandonProject } from '../workspace/session.js';
import { projectChatOff, sessionCovered, useIsInPlace, useWorkspaceStore } from '../workspace/store.js';
import { useFlag } from '../flags/store.js';
import { folderDecision } from './folderAction.js';
import { useFillWindowBar } from './slots.js';
import { openSettings, setSettingsArea } from '../settings/settingsDialogStore.js';
import { useSettingsStore } from '../settings/store.js';
import { useWorkbenchStore } from '../workbench/store.js';
import { studio } from '../bridge.js';

/** Mid-turn the pen holds the press rather than folding it into the running turn, so the turn is no longer part of this question (ONL-2379). */
export function pillCanSubmit(state: Pick<AgentUiState, 'hasSession' | 'connection'>): boolean {
  return canSubmitPrompt(state);
}

/** No `done`: every end of streaming publishes it, a dead turn included, so it would report success for failed work (ONL-2455). */
export function railStatusFor(state: {
  isRightRailHidden: boolean;
  isTurnRunning: boolean;
  needsAttention: boolean;
}): TabStatus | undefined {
  if (!state.isRightRailHidden) return undefined;
  if (state.needsAttention) return 'waiting';
  return state.isTurnRunning ? 'working' : undefined;
}

export function EditorBarSlot({
  onExitToProjects, onConnectGithub, isExportOpen = false,
}: {
  onExitToProjects: () => void;
  onConnectGithub: () => void;
  /** The export panel shares the right rail, so it stays open for an export where no chat runs. */
  isExportOpen?: boolean;
}): React.JSX.Element | null {
  useEffect(() => subscribeToAgent(), []);

  const worktreePath = useCanvasStore((state) => state.project?.path);
  const workspace = useWorkspaceStore((state) => state.workspace);
  const wbProfile = useWorkbenchStore((state) => state.profile);
  const wbDiff = useWorkbenchStore((state) => state.diffReport);
  const wbVerify = useWorkbenchStore((state) => state.verifyResult);
  const projectsRailOpen = useWorkbenchStore((state) => state.projectsRailOpen);
  const harness = useSettingsStore((state) => state.harness);
  const isSwitching = useWorkspaceStore(sessionCovered);
  const isInPlace = useIsInPlace();
  const inPlaceChatFlag = useFlag('in-place-chat');
  const inPlaceChat = inPlaceChatFlag || import.meta.env.RENDERER_VITE_ONLOOK_CLOUD === 'false';
  const isChatOff = useWorkspaceStore((state) => projectChatOff(state.workspace, inPlaceChat));
  const canSubmit = useAgentStore(pillCanSubmit);
  const isTurnRunning = useAgentStore((state) => state.isStreaming);
  const needsAttention = useAgentStore((state) => state.needsAttention);
  const row = useGitStatusStore((state) =>
    worktreePath === undefined ? undefined : state.rows[worktreePath],
  );
  const defaults = useGitStatusStore((state) => state.defaults);
  const leftHidden = useCanvasStore((state) => isRailHidden(state, 'left'));
  const rightHidden = useCanvasStore((state) => isRailHidden(state, 'right'));
  const working = useGitStatusStore((state) =>
    worktreePath === undefined ? undefined : state.working[worktreePath],
  );
  const held = useGitStatusStore((state) =>
    worktreePath === undefined ? undefined : state.held[worktreePath],
  );
  const pen = useAgentStore((state) => state.pen);
  const failure = useGitStatusStore((state) => worktreePath === undefined ? undefined : state.failures[worktreePath]);
  const queuedAction = queuedActionFor(held, pen);

  useEffect(() => {
    if (isChatOff && !rightHidden && !isExportOpen) useCanvasStore.getState().setRail('right', true);
  }, [isChatOff, rightHidden, isExportOpen]);

  const slots = useMemo((): ChromeSlots => {
    const next: ChromeSlots = {};
    // The only way back to projects, so not gated on a worktree; inert mid-switch.
    next.showFolder = !isSwitching;
    // Present before the worktree exists so the cluster never reflows (ONL-2312).
    const settled = worktreePath !== undefined && !isSwitching;
    const rightStatus = railStatusFor({
      isRightRailHidden: rightHidden,
      isTurnRunning: settled && isTurnRunning,
      needsAttention: settled && needsAttention,
    });
    next.rails = {
      left: leftHidden,
      right: rightHidden,
      ...(rightStatus === undefined ? {} : { rightStatus }),
      ...(isChatOff ? { hasRight: false as const } : {}),
    };
    const activeStage = wbProfile?.stage ?? 'design';
    const activeTask = wbProfile?.tasks?.find((item) => item.id === wbProfile.activeTaskId) ?? wbProfile?.tasks?.[0];
    if (settled) next.workbench = {
      projectName: workspace?.workspaceName ?? 'Untitled Project',
      ...(activeTask?.title ? { activeTaskTitle: activeTask.title } : {}),
      repoLabel: workspace?.sourceRepoName ?? '',
      branch: wbDiff?.branch || workspace?.branchName || 'local',
      worktreeMode: isInPlace ? 'in-place' : 'worktree',
      stage: activeStage,
      stageStatuses: {
        demand: wbProfile?.requirementSummary ? 'passed' : 'idle',
        design: activeStage === 'design' ? 'active' : 'passed',
        develop: wbDiff?.hasRisk ? 'warning' : (wbDiff?.files.length ?? 0) > 0 ? 'passed' : 'idle',
        preview: activeStage === 'preview' ? 'active' : 'idle',
        test: wbVerify ? (wbVerify.ok ? 'passed' : 'warning') : wbDiff?.hasRisk ? 'warning' : 'idle',
        release: activeStage === 'release' ? 'active' : 'idle',
      },
      aiLabel: harness === 'antigravity' ? 'Antigravity' : harness === 'claude' ? 'Claude Code' : 'Codex',
      changedCount: wbDiff?.files.length ?? 0,
      hasDiffRisk: wbDiff?.hasRisk === true,
      projectsRailOpen,
    };
    if (!isInPlace) next.git = {
      ...(settled && row !== undefined ? { row } : {}),
      defaults,
      isWorking: settled && working !== undefined,
      ...(settled && failure !== undefined ? { failure } : {}),
      ...(settled && working !== undefined ? { workingAction: working.action } : {}),
      canSubmit: settled && canSubmit,
      ...(settled && queuedAction !== undefined ? { queuedAction } : {}),
    };
    return next;
  }, [isSwitching, worktreePath, workspace, wbProfile, wbDiff, wbVerify, projectsRailOpen, harness, row, defaults, working, failure, queuedAction, canSubmit, isTurnRunning, needsAttention, leftHidden, rightHidden, isInPlace, isChatOff]);

  useFillWindowBar(slots, worktreePath !== undefined && !isSwitching ? 'live' : 'thawing');

  useEffect(() => {
    return studio().onChromeAction((action) => {
      if (action.slot === 'folder') {
        const decision = folderDecision(action, isSwitching);
        if (decision === 'ignore') return;
        if (decision === 'abandon-then-exit') abandonProject();
        onExitToProjects();
        return;
      }
      if (action.slot === 'rail') {
        if (action.side === 'left') {
          const nextOpen = action.hidden === undefined ? !projectsRailOpen : !action.hidden;
          useWorkbenchStore.getState().setProjectsRailOpen(nextOpen);
          useCanvasStore.getState().setRail('left', !nextOpen);
          return;
        }
        if (action.hidden === undefined) useCanvasStore.getState().toggleRail(action.side);
        else useCanvasStore.getState().setRail(action.side, action.hidden);
        return;
      }
      if (action.slot === 'stage') {
        void useWorkbenchStore.getState().setStage(action.stage);
        return;
      }
      if (action.slot === 'projectsRail') {
        const nextOpen = !projectsRailOpen;
        useWorkbenchStore.getState().setProjectsRailOpen(nextOpen);
        useCanvasStore.getState().setRail('left', !nextOpen);
        return;
      }
      if (action.slot === 'openSettings') {
        openSettings('menu');
        setSettingsArea(action.area === 'project' ? 'project' : 'global');
        return;
      }
      if (action.slot === 'openImport') {
        useWorkbenchStore.getState().openImportModal();
        return;
      }
      if (worktreePath === undefined) return;
      const store = useGitStatusStore.getState();
      const state = pillStateOf(row, defaults, working !== undefined, working?.action);
      const base = row?.measurement.baseBranch ?? '';
      const connectViaBrowser = row?.measurement.connectViaBrowser === true;

      const dispatch = (result: GitClickResult): void => {
        if (result.kind === 'connect-github') {
          onConnectGithub();
        } else if (result.kind === 'open-browser') {
          noteBrowserOpen(worktreePath);
          window.open(result.url, '_blank', 'noopener');
        } else if (result.kind === 'send') {
          void store.click(worktreePath, result.action, t(result.key, { base }), useAgentStore.getState().pen);
        }
      };

      if (action.kind === 'action') {
        const pen = useAgentStore.getState().pen;
        const takeBack = takeBackFor(store.held[worktreePath], pen);
        if (takeBack !== undefined) {
          void store.click(worktreePath, takeBack.action, takeBack.text, pen);
          return;
        }
        if (working !== undefined || actionFor(state, canSubmit, connectViaBrowser).kind === 'none') {
          noteNoActionPress(worktreePath, working !== undefined ? 'working' : promptKeyFor(state) === undefined ? 'passive-state' : 'agent-unavailable');
          return;
        }
        dispatch(actionFor(state, canSubmit, connectViaBrowser));
        return;
      }
      const option = action.option as GitDropdownOption;
      if (isNoPrOption(option)) void store.setDefault({ noPr: option });
      else if (isReadyOption(option)) void store.setDefault({ ready: option });
      dispatch(pickFor(state, option, canSubmit));
    });
  }, [onExitToProjects, onConnectGithub, isSwitching, projectsRailOpen, worktreePath, row, defaults, working, canSubmit]);

  return null;
}
