import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'bun:test';
import { antigravityCommandsFor, type AgentConnection, type StudioEvent } from '@studio/events';
import { agyCandidates, resolveAgyBin } from './index.js';
import { StdioRpc } from './rpc.js';
import {
  AcpSession,
  agyModeFor,
  effortLevelsFromAcp,
  isAntigravityAuthFailure,
  isAntigravityMissingFailure,
  localAcpMcpServers,
  parseAcpModels,
  type AcpSessionNewResult,
} from './session.js';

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
    const winEnv = { LOCALAPPDATA: 'C:\\test-home\\AppData\\Local', APPDATA: 'C:\\test-home\\AppData\\Roaming' };
    const winCandidates = agyCandidates('win32', 'C:\\test-home', winEnv);
    expect(winCandidates).toContain('C:\\test-home\\AppData\\Local\\agy\\bin\\agy.exe');
    expect(winCandidates).toContain('C:\\test-home\\AppData\\Roaming\\npm\\agy.cmd');
    expect(resolveAgyBin({
      platform: 'win32',
      home: 'C:\\test-home',
      env: winEnv,
      override: undefined,
      findOnPath: () => undefined,
      exists: (path) => path === 'C:\\test-home\\AppData\\Roaming\\npm\\agy.cmd',
    })).toBe('C:\\test-home\\AppData\\Roaming\\npm\\agy.cmd');

    const macCandidates = agyCandidates('darwin', '/test-home', {});
    expect(macCandidates).toContain('/opt/homebrew/bin/agy');
    expect(macCandidates).toContain('/Applications/Antigravity.app/Contents/Resources/app/bin/agy');
    expect(resolveAgyBin({
      platform: 'darwin',
      home: '/test-home',
      env: {},
      override: undefined,
      findOnPath: () => undefined,
      exists: (path) => path === '/Applications/Antigravity.app/Contents/Resources/app/bin/agy',
    })).toBe('/Applications/Antigravity.app/Contents/Resources/app/bin/agy');
  });

  it('injects local SeaOtter canvas MCP server via HTTP Bearer first and falls back to stdio or empty', () => {
    const dir = mkdtempSync(join(tmpdir(), 'seaotter-acp-mcp-'));
    try {
      const httpFile = join(dir, 'mcp-http.json');
      writeFileSync(
        httpFile,
        JSON.stringify({
          url: 'http://127.0.0.1:47820/mcp',
          token: 'tok-secret-123',
          stdio: { command: '/usr/local/bin/node', args: ['/test-home/mcp-bridge.mjs'] },
        }),
      );
      expect(localAcpMcpServers(httpFile)).toEqual([
        {
          type: 'http',
          name: 'onlook',
          url: 'http://127.0.0.1:47820/mcp',
          headers: [{ name: 'Authorization', value: 'Bearer tok-secret-123' }],
        },
      ]);

      const stdioFile = join(dir, 'mcp-stdio.json');
      writeFileSync(
        stdioFile,
        JSON.stringify({
          stdio: { command: '/usr/local/bin/node', args: ['/test-home/mcp-bridge.mjs'] },
        }),
      );
      expect(localAcpMcpServers(stdioFile)).toEqual([
        {
          name: 'onlook',
          command: '/usr/local/bin/node',
          args: ['/test-home/mcp-bridge.mjs'],
          env: [],
        },
      ]);

      const corruptFile = join(dir, 'mcp-corrupt.json');
      writeFileSync(corruptFile, '{not-valid-json');
      expect(localAcpMcpServers(corruptFile)).toEqual([]);
      expect(localAcpMcpServers(join(dir, 'absent.json'))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('distinguishes missing agy CLI from unauthenticated ACP errors and maps OS install commands', () => {
    expect(isAntigravityAuthFailure('Authentication required (-32000)')).toBe(true);
    expect(isAntigravityAuthFailure('Error: user is not logged in')).toBe(true);
    expect(isAntigravityAuthFailure('connection reset')).toBe(false);

    expect(isAntigravityMissingFailure('could not start agy: spawn agy ENOENT')).toBe(true);
    expect(isAntigravityMissingFailure('Authentication required (-32000)')).toBe(false);

    expect(antigravityCommandsFor('darwin').installCommand).toBe('curl -fsSL https://antigravity.google/cli/install.sh | bash');
    expect(antigravityCommandsFor('win32').installCommand).toBe('irm https://antigravity.google/cli/install.ps1 | iex');
    expect(antigravityCommandsFor('win32').loginCommand).toBe('agy login');
  });

  it('restores ACP transcript explicitly with isRestoringTranscript=true and suppresses errors when closed mid-connect', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'seaotter-acp-lifecycle-'));
    try {
      const emitted: { type: string; restoring: boolean }[] = [];
      const connections: AgentConnection[] = [];
      const restored: StudioEvent[] = [
        { type: 'message.user', eventId: 'ev-1', seq: 1, ts: 1, sessionId: 'old', cwd: dir, turnId: 't1', text: 'hello', origin: 'user' },
      ];
      let session!: AcpSession;
      session = new AcpSession({
        cwd: dir,
        bin: process.execPath,
        restoredEvents: restored,
        onEvent: (event) => emitted.push({ type: event.type, restoring: session.isRestoringTranscript }),
        onState: () => {},
        onConnection: (conn) => connections.push(conn),
      });
      expect(session.events).toHaveLength(0);
      session.restoreTranscript();
      expect(session.storedRows).toBe(1);
      expect(emitted).toEqual([{ type: 'message.user', restoring: true }]);

      const rpc = new StdioRpc(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: dir });
      await rpc.close(200);
      expect(rpc.isClosed).toBe(true);

      session.open();
      await session.close();
      expect(emitted.some((entry) => entry.type === 'session.error')).toBe(false);
      expect(connections).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
