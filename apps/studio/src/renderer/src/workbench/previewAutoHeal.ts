export const AUTO_HEAL_MAX_ATTEMPTS = 2;
export const AUTO_HEAL_STABLE_RESET_MS = 10_000;

export interface PreviewViewportBucket {
  nonce: number;
  url: string;
  errors: readonly string[];
  settled: boolean;
}

export interface PreviewAutoHealState {
  fingerprint: string;
  attempts: number;
  circuitBroken: boolean;
}

export function emptyViewportBucket(nonce = 0, url = ''): PreviewViewportBucket {
  return { nonce, url, errors: [], settled: false };
}

export function buildPreviewErrorFingerprint(
  url: string,
  errors: readonly string[],
  loadError: { code: number; description: string } | null,
): string {
  if (loadError !== null) {
    return `offline:${url}:${String(loadError.code)}:${loadError.description}`;
  }
  if (errors.length === 0) return '';
  const tail = errors.slice(-3).map((entry) => entry.trim().slice(0, 120)).join('|');
  return `runtime:${url}:${tail}`;
}

export type AutoHealEvaluation =
  | { action: 'hold' }
  | { action: 'waiting-reload' }
  | { action: 'healthy-reset' }
  | { action: 'dispatch'; fingerprint: string; attempts: number; latestErrors: string }
  | { action: 'circuit-broken'; fingerprint: string; attempts: number };

export interface EvaluateAutoHealInput {
  enabled: boolean;
  isProducing: boolean;
  justFinishedTurn: boolean;
  isExternal: boolean;
  effectiveUrl: string;
  expectedNonce: number;
  turnNonce: number;
  lastDispatchedTurnNonce: number;
  desktop: PreviewViewportBucket;
  mobile: PreviewViewportBucket;
  currentState: PreviewAutoHealState;
  /** True only after the page stays clean without runtime errors for AUTO_HEAL_STABLE_RESET_MS. */
  stableClean?: boolean;
}

/**
 * Pure Auto-Heal state evaluation.
 *
 * Ensures we never dispatch on stale errors captured before a post-turn reload
 * settles, resets attempts only once the newly loaded page settles cleanly with
 * zero errors, and never resets cumulative attempts across reloads for the same
 * error fingerprint.
 */
export function evaluateAutoHeal(input: EvaluateAutoHealInput): AutoHealEvaluation {
  if (!input.effectiveUrl) {
    return input.currentState.fingerprint !== '' || input.currentState.attempts !== 0
      ? { action: 'healthy-reset' }
      : { action: 'hold' };
  }
  if (input.isExternal || input.isProducing) {
    return { action: 'hold' };
  }
  // In the exact render where a turn transitions from producing -> idle,
  // a preview reload is being scheduled. Never evaluate old errors from that render.
  if (input.justFinishedTurn) {
    return { action: 'waiting-reload' };
  }

  const desktopCurrent = input.desktop.nonce === input.expectedNonce && input.desktop.url === input.effectiveUrl;
  const mobileCurrent = input.mobile.nonce === input.expectedNonce && input.mobile.url === input.effectiveUrl;

  if (!desktopCurrent || !mobileCurrent || !input.desktop.settled || !input.mobile.settled) {
    return { action: 'waiting-reload' };
  }

  const combinedErrors = [...input.desktop.errors, ...input.mobile.errors];
  if (combinedErrors.length === 0) {
    if (input.currentState.fingerprint !== '' || input.currentState.attempts !== 0) {
      return input.stableClean === false ? { action: 'hold' } : { action: 'healthy-reset' };
    }
    return { action: 'hold' };
  }

  if (!input.enabled) {
    return { action: 'hold' };
  }

  const fingerprint = buildPreviewErrorFingerprint(input.effectiveUrl, combinedErrors, null);
  const sameFingerprint = input.currentState.fingerprint === fingerprint;

  if (sameFingerprint) {
    if (input.lastDispatchedTurnNonce === input.turnNonce) {
      return { action: 'hold' };
    }
    if (input.currentState.attempts >= AUTO_HEAL_MAX_ATTEMPTS) {
      return { action: 'circuit-broken', fingerprint, attempts: input.currentState.attempts };
    }
    return {
      action: 'dispatch',
      fingerprint,
      attempts: input.currentState.attempts + 1,
      latestErrors: combinedErrors.slice(-4).join('\n'),
    };
  }

  return {
    action: 'dispatch',
    fingerprint,
    attempts: 1,
    latestErrors: combinedErrors.slice(-4).join('\n'),
  };
}
