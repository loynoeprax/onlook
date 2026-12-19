import { describe, expect, it } from 'bun:test';
import { isBackEdge } from './SpecDiagrams.js';

describe('SpecDiagrams cyclic back-edge detection', () => {
  it('detects return edges and self-loops while preserving forward flow edges', () => {
    const order = new Map([
      ['select-preset', 0],
      ['start-pause', 1],
      ['tick-countdown', 2],
      ['reset-complete', 3],
      ['append-history', 4],
    ]);

    expect(isBackEdge('select-preset', 'start-pause', order)).toBe(false);
    expect(isBackEdge('tick-countdown', 'reset-complete', order)).toBe(false);
    expect(isBackEdge('reset-complete', 'select-preset', order)).toBe(true);
    expect(isBackEdge('tick-countdown', 'tick-countdown', order)).toBe(true);
    expect(isBackEdge('unknown', 'select-preset', order)).toBe(false);
  });
});
