import { describe, expect, it } from 'bun:test';
import { agyModeFor, effortLevelsFromAcp, parseAcpModels, type AcpSessionNewResult } from './session.js';

const SAMPLE_SESSION_NEW: AcpSessionNewResult = {
  sessionId: 'sess-123',
  configOptions: [
    {
      id: 'model',
      category: 'model',
      type: 'select',
      currentValue: 'gemini-4-neon',
      options: [
        { value: 'gemini-4-neon', name: 'Gemini Neon' },
        { value: 'gemini-4-carbon', name: 'Gemini Carbon' },
      ],
    },
    {
      id: 'thought_level',
      category: 'thought_level',
      type: 'select',
      currentValue: 'high',
      options: [
        { value: 'low', name: 'Low' },
        { value: 'medium', name: 'Medium' },
        { value: 'high', name: 'High' },
        { value: 'xhigh', name: 'Extra' },
      ],
    },
  ],
};

describe('Antigravity ACP helpers', () => {
  it('parses base model families and attaches supported effort levels from configOptions', () => {
    const models = parseAcpModels(SAMPLE_SESSION_NEW);
    expect(models).toHaveLength(2);
    expect(models[0]).toEqual({
      value: 'gemini-4-neon',
      displayName: 'Gemini Neon',
      supportedEffortLevels: ['low', 'medium', 'high', 'xhigh'],
    });
    expect(effortLevelsFromAcp(SAMPLE_SESSION_NEW)).toEqual(['low', 'medium', 'high', 'xhigh']);
  });

  it('maps Onlook permission modes to agy acp mode IDs', () => {
    expect(agyModeFor('default')).toBe('default');
    expect(agyModeFor('acceptEdits')).toBe('accept-edits');
    expect(agyModeFor('plan')).toBe('plan');
  });

  it('falls back to availableModels when configOptions is absent', () => {
    const fallback = parseAcpModels({
      models: {
        availableModels: [{ modelId: 'gemini-4-hydrogen-high', name: 'Gemini Hydrogen (High)' }],
      },
    });
    expect(fallback).toEqual([{ value: 'gemini-4-hydrogen-high', displayName: 'Gemini Hydrogen (High)' }]);
  });
});
