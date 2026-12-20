import { describe, expect, it } from 'bun:test';
import {
  buildPreviewErrorFingerprint,
  emptyViewportBucket,
  evaluateAutoHeal,
} from './previewAutoHeal.js';

const URL = 'http://127.0.0.1:5173/';
const ERR = 'Uncaught TypeError: Cannot read properties of undefined';
const FP = buildPreviewErrorFingerprint(URL, [ERR], null);

describe('previewAutoHeal turn & reload synchronization', () => {
  it('never dispatches on stale errors when a turn just finished and waits for new page load', () => {
    const decision = evaluateAutoHeal({
      enabled: true,
      isProducing: false,
      justFinishedTurn: true,
      isExternal: false,
      effectiveUrl: URL,
      expectedNonce: 1,
      turnNonce: 1,
      lastDispatchedTurnNonce: 0,
      desktop: { nonce: 1, url: URL, errors: [ERR], settled: true },
      mobile: { nonce: 1, url: URL, errors: [], settled: true },
      currentState: { fingerprint: FP, attempts: 1, circuitBroken: false },
    });
    expect(decision).toEqual({ action: 'waiting-reload' });
  });

  it('resets state with zero dispatch when the reloaded page settles cleanly', () => {
    const decision = evaluateAutoHeal({
      enabled: true,
      isProducing: false,
      justFinishedTurn: false,
      isExternal: false,
      effectiveUrl: URL,
      expectedNonce: 2,
      turnNonce: 1,
      lastDispatchedTurnNonce: 0,
      desktop: { nonce: 2, url: URL, errors: [], settled: true },
      mobile: { nonce: 2, url: URL, errors: [], settled: true },
      currentState: { fingerprint: FP, attempts: 1, circuitBroken: false },
    });
    expect(decision).toEqual({ action: 'healthy-reset' });
  });

  it('holds while waiting for the new reload nonce, then escalates to attempt 2 and circuit-breaks', () => {
    const waiting = evaluateAutoHeal({
      enabled: true,
      isProducing: false,
      justFinishedTurn: false,
      isExternal: false,
      effectiveUrl: URL,
      expectedNonce: 2,
      turnNonce: 1,
      lastDispatchedTurnNonce: 0,
      desktop: emptyViewportBucket(1, URL),
      mobile: { nonce: 2, url: URL, errors: [ERR], settled: true },
      currentState: { fingerprint: FP, attempts: 1, circuitBroken: false },
    });
    expect(waiting).toEqual({ action: 'waiting-reload' });

    const attempt2 = evaluateAutoHeal({
      enabled: true,
      isProducing: false,
      justFinishedTurn: false,
      isExternal: false,
      effectiveUrl: URL,
      expectedNonce: 2,
      turnNonce: 1,
      lastDispatchedTurnNonce: 0,
      desktop: { nonce: 2, url: URL, errors: [ERR], settled: true },
      mobile: { nonce: 2, url: URL, errors: [], settled: true },
      currentState: { fingerprint: FP, attempts: 1, circuitBroken: false },
    });
    expect(attempt2).toMatchObject({ action: 'dispatch', fingerprint: FP, attempts: 2 });

    const broken = evaluateAutoHeal({
      enabled: true,
      isProducing: false,
      justFinishedTurn: false,
      isExternal: false,
      effectiveUrl: URL,
      expectedNonce: 3,
      turnNonce: 2,
      lastDispatchedTurnNonce: 1,
      desktop: { nonce: 3, url: URL, errors: [ERR], settled: true },
      mobile: { nonce: 3, url: URL, errors: [], settled: true },
      currentState: { fingerprint: FP, attempts: 2, circuitBroken: false },
    });
    expect(broken).toEqual({ action: 'circuit-broken', fingerprint: FP, attempts: 2 });
  });

  it('does not reset attempts before the 10s clean stability window expires', () => {
    const held = evaluateAutoHeal({
      enabled: true,
      isProducing: false,
      justFinishedTurn: false,
      isExternal: false,
      effectiveUrl: URL,
      expectedNonce: 2,
      turnNonce: 1,
      lastDispatchedTurnNonce: 0,
      desktop: { nonce: 2, url: URL, errors: [], settled: true },
      mobile: { nonce: 2, url: URL, errors: [], settled: true },
      currentState: { fingerprint: FP, attempts: 1, circuitBroken: false },
      stableClean: false,
    });
    expect(held).toEqual({ action: 'hold' });

    const reset = evaluateAutoHeal({
      enabled: true,
      isProducing: false,
      justFinishedTurn: false,
      isExternal: false,
      effectiveUrl: URL,
      expectedNonce: 2,
      turnNonce: 1,
      lastDispatchedTurnNonce: 0,
      desktop: { nonce: 2, url: URL, errors: [], settled: true },
      mobile: { nonce: 2, url: URL, errors: [], settled: true },
      currentState: { fingerprint: FP, attempts: 1, circuitBroken: false },
      stableClean: true,
    });
    expect(reset).toEqual({ action: 'healthy-reset' });
  });
});
