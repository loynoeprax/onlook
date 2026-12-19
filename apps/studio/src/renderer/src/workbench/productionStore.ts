import { create } from 'zustand';
import type { HarnessId, SessionState, ToolCallView, TouchedFileView } from '@studio/events';
import { useWorkbenchStore } from './store.js';

let lastCompletedWriteCount = 0;
let lastStreamingState = false;
let diffRefreshTimer: ReturnType<typeof setTimeout> | undefined;

export interface ProductionState {
  workspacePath?: string;
  harnessId?: HarnessId;
  modelLabel?: string;
  isStreaming: boolean;
  turnStartedAt?: number;
  turnPhase?: 'pending' | 'compacting' | 'responding';
  awaitingApproval: readonly ToolCallView[];
  toolCalls: readonly ToolCallView[];
  touchedFiles: readonly TouchedFileView[];
  latestThinking?: string;
  latestDurationMs?: number;
  latestTokens?: { input: number; output: number; total?: number };
  lastError?: string;
}

const INITIAL_PRODUCTION: ProductionState = {
  isStreaming: false,
  awaitingApproval: [],
  toolCalls: [],
  touchedFiles: [],
};

export const useProductionStore = create<ProductionState>()(() => INITIAL_PRODUCTION);

export function syncSessionToProductionStore(
  workspacePath: string | undefined,
  state: SessionState,
): void {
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
      ...(workspacePath !== undefined ? { workspacePath } : {}),
      ...(state.harnessId !== undefined ? { harnessId: state.harnessId } : {}),
      ...(modelLabel !== undefined ? { modelLabel } : {}),
      isStreaming: state.isStreaming,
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
    },
    true,
  );

  if (workspacePath) {
    const completedWrites = toolCalls.filter(
      (call) => (call.kind === 'edit' || call.kind === 'delete' || call.kind === 'move' || call.kind === 'execute') && call.status === 'completed',
    ).length;
    const turnJustEnded = lastStreamingState && !state.isStreaming;
    if (completedWrites !== lastCompletedWriteCount || turnJustEnded) {
      lastCompletedWriteCount = completedWrites;
      clearTimeout(diffRefreshTimer);
      diffRefreshTimer = setTimeout(() => {
        void useWorkbenchStore.getState().refreshDiff(workspacePath);
      }, 450);
    }
    lastStreamingState = state.isStreaming;
  }
}
