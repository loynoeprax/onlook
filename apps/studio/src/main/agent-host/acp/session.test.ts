import { describe, expect, it } from 'bun:test';
import { agyCandidates, resolveAgyBin } from './index.js';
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

  it('discovers Antigravity CLI off-PATH on Windows and macOS', () => {
    const winEnv = { LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local', APPDATA: 'C:\\Users\\dev\\AppData\\Roaming' };
    const winCandidates = agyCandidates('win32', 'C:\\Users\\dev', winEnv);
    expect(winCandidates).toContain('C:\\Users\\dev\\AppData\\Local\\agy\\bin\\agy.exe');
    expect(winCandidates).toContain('C:\\Users\\dev\\AppData\\Roaming\\npm\\agy.cmd');
    expect(resolveAgyBin({
      platform: 'win32',
      home: 'C:\\Users\\dev',
      env: winEnv,
      override: undefined,
      findOnPath: () => undefined,
      exists: (path) => path === 'C:\\Users\\dev\\AppData\\Roaming\\npm\\agy.cmd',
    })).toBe('C:\\Users\\dev\\AppData\\Roaming\\npm\\agy.cmd');

    const macCandidates = agyCandidates('darwin', '/Users/dev', {});
    expect(macCandidates).toContain('/opt/homebrew/bin/agy');
    expect(macCandidates).toContain('/Applications/Antigravity.app/Contents/Resources/app/bin/agy');
    expect(resolveAgyBin({
      platform: 'darwin',
      home: '/Users/dev',
      env: {},
      override: undefined,
      findOnPath: () => undefined,
      exists: (path) => path === '/Applications/Antigravity.app/Contents/Resources/app/bin/agy',
    })).toBe('/Applications/Antigravity.app/Contents/Resources/app/bin/agy');
  });
});
