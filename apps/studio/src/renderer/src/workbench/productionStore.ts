import { create } from 'zustand';
import type { HarnessId, SessionState, ToolCallView, TouchedFileView } from '@studio/events';
import { useWorkbenchStore } from './store.js';

let lastCompletedWriteCount = 0;
let lastStreamingState = false;
let diffRefreshTimer: ReturnType<typeof setTimeout> | undefined;
let trackedWorkspacePath: string | null = null;

export interface ProductionState {
  workspacePath: string | null;
  harnessId?: HarnessId;
  modelLabel?: string;
  isStreaming: boolean;
  latestTurnId?: string;
  turnStartedAt?: number;
  turnPhase?: 'pending' | 'compacting' | 'responding';
  awaitingApproval: readonly ToolCallView[];
  toolCalls: readonly ToolCallView[];
  touchedFiles: readonly TouchedFileView[];
  latestThinking?: string;
  latestDurationMs?: number;
  latestTokens?: { input: number; output: number; total?: number };
  lastError?: string;
  resetProduction: () => void;
}

function resetProductionState(): void {
  clearTimeout(diffRefreshTimer);
  diffRefreshTimer = undefined;
  lastCompletedWriteCount = 0;
  lastStreamingState = false;
  trackedWorkspacePath = null;
  useProductionStore.setState(INITIAL_PRODUCTION, true);
}

const INITIAL_PRODUCTION: ProductionState = {
  workspacePath: null,
  isStreaming: false,
  awaitingApproval: [],
  toolCalls: [],
  touchedFiles: [],
  resetProduction: resetProductionState,
};

export const useProductionStore = create<ProductionState>()(() => INITIAL_PRODUCTION);

export function syncSessionToProductionStore(
  workspacePath: string | undefined,
  state: SessionState,
): void {
  const normalizedPath = workspacePath || null;
  if (!normalizedPath || normalizedPath !== trackedWorkspacePath) {
    clearTimeout(diffRefreshTimer);
    diffRefreshTimer = undefined;
    lastCompletedWriteCount = 0;
    lastStreamingState = false;
    trackedWorkspacePath = normalizedPath;
    if (!normalizedPath) {
      useProductionStore.setState(INITIAL_PRODUCTION, true);
      return;
    }
  }

  const toolCalls: ToolCallView[] = [];
  let latestThinking: string | undefined;
  let latestDurationMs: number | undefined;
  let latestTokens: { input: number; output: number; total?: number } | undefined;
  let lastError: string | undefined;

  for (const item of state.items) {
    if (item.kind === 'tools') {
      for (const call of item.calls) {
        toolCalls.push(call);
      }
    } else if (item.kind === 'assistant-thinking' && item.text.trim()) {
      latestThinking = item.text.trim();
    } else if (item.kind === 'assistant-text') {
      if (typeof item.durationMs === 'number') latestDurationMs = item.durationMs;
      if (item.tokens) {
        latestTokens = {
          input: item.tokens.input ?? 0,
          output: item.tokens.output ?? 0,
          ...(typeof item.tokens.total === 'number' ? { total: item.tokens.total } : {}),
        };
      }
    } else if (item.kind === 'error' && item.message) {
      lastError = item.message;
    }
  }

  const pickedModel = state.modelSelection.kind === 'picked' ? state.modelSelection.model : undefined;
  const chosenModel = pickedModel ? state.models.find((m) => m.value === pickedModel) : undefined;
  const modelLabel = chosenModel?.displayName ?? pickedModel;

  useProductionStore.setState(
    {
      workspacePath: normalizedPath,
      ...(state.harnessId !== undefined ? { harnessId: state.harnessId } : {}),
      ...(modelLabel !== undefined ? { modelLabel } : {}),
      isStreaming: state.isStreaming,
      ...(state.latestTurnId !== undefined ? { latestTurnId: state.latestTurnId } : {}),
      ...(state.turnStartedAt !== undefined ? { turnStartedAt: state.turnStartedAt } : {}),
      ...(state.turnProgress?.phase !== undefined ? { turnPhase: state.turnProgress.phase } : {}),
      awaitingApproval: state.awaitingApproval,
      toolCalls,
      touchedFiles: state.touchedFiles,
      ...(latestThinking !== undefined ? { latestThinking } : {}),
      ...(latestDurationMs !== undefined ? { latestDurationMs } : {}),
      ...(latestTokens !== undefined ? { latestTokens } : {}),
      ...(lastError !== undefined || state.error?.message !== undefined
        ? { lastError: state.error?.message ?? lastError }
        : {}),
      resetProduction: resetProductionState,
    },
    true,
  );

  const completedWrites = toolCalls.filter(
    (call) =>
      (call.kind === 'edit' || call.kind === 'delete' || call.kind === 'move' || call.kind === 'execute') &&
      call.status === 'completed',
  ).length;
  const turnJustEnded = lastStreamingState && !state.isStreaming;
  if (completedWrites !== lastCompletedWriteCount || turnJustEnded) {
    lastCompletedWriteCount = completedWrites;
    clearTimeout(diffRefreshTimer);
    diffRefreshTimer = setTimeout(() => {
      if (trackedWorkspacePath === normalizedPath) {
        void useWorkbenchStore.getState().refreshDiff(normalizedPath);
      }
    }, 450);
  }
  lastStreamingState = state.isStreaming;
}
