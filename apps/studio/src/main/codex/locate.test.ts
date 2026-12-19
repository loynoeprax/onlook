import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'bun:test';
import { resolveCodex } from '../agent-host/appserver/resolve.js';
import { codexCandidates, resolveHealthyCodexDir } from './locate.js';

const NPM_SCRIPT_SHIM = [
  '@ECHO off',
  'GOTO start',
  ':find_dp0',
  'SET dp0=%~dp0',
  'EXIT /b',
  ':start',
  'SETLOCAL',
  'CALL :find_dp0',
  '',
  'IF EXIST "%dp0%\\node.exe" (',
  '  SET "_prog=%dp0%\\node.exe"',
  ') ELSE (',
  '  SET "_prog=node"',
  '  SET PATHEXT=%PATHEXT:;.JS;=;%',
  ')',
  '',
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*',
  '',
].join('\r\n');

describe('cross-platform Codex CLI discovery', () => {
  it('lists Windows and macOS install locations', () => {
    const winEnv = { LOCALAPPDATA: 'C:\\test-home\\AppData\\Local', APPDATA: 'C:\\test-home\\AppData\\Roaming' };
    const win = codexCandidates('win32', 'C:\\test-home', winEnv);
    expect(win).toContain('C:\\test-home\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe');
    expect(win).toContain('C:\\test-home\\.codex\\packages\\standalone\\current\\bin\\codex.exe');
    expect(win).toContain('C:\\test-home\\AppData\\Roaming\\npm\\codex.cmd');

    const mac = codexCandidates('darwin', '/test-home', {});
    expect(mac).toContain('/opt/homebrew/bin/codex');
    expect(mac).toContain('/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex');
  });

  it('unwraps a Windows npm .cmd shim to its healthy vendor directory', () => {
    const shimPath = 'C:\\test-home\\AppData\\Roaming\\npm\\codex.cmd';
    const vendorDir = 'C:\\test-home\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\bin';
    const found = resolveHealthyCodexDir(shimPath, 'win32', 'x64', {
      exists: (path) => path === shimPath || path === vendorDir,
      readText: () => NPM_SCRIPT_SHIM,
      isHealthy: (dir) => dir === vendorDir,
    });
    expect(found).toBe(vendorDir);
  });

  it('refuses a cached x86_64 macOS codex bundle when native arm64 is expected', () => {
    const root = mkdtempSync(join(tmpdir(), 'seaotter-codex-arch-'));
    try {
      const intelVendor = join(root, 'vendor', 'x86_64-apple-darwin');
      mkdirSync(join(intelVendor, 'bin'), { recursive: true });
      mkdirSync(join(intelVendor, 'codex-path'), { recursive: true });
      mkdirSync(join(intelVendor, 'codex-resources'), { recursive: true });
      const binPath = join(intelVendor, 'bin', 'codex');
      writeFileSync(binPath, '#!/bin/sh\nexit 0\n');
      chmodSync(binPath, 0o755);
      writeFileSync(
        join(intelVendor, 'codex-package.json'),
        JSON.stringify({
          layoutVersion: 1,
          version: '0.177.4',
          target: 'x86_64-apple-darwin',
          variant: 'release',
          entrypoint: 'bin/codex',
          resourcesDir: 'codex-resources',
          pathDir: 'codex-path',
        }),
      );

      expect(resolveCodex(root, 'aarch64-apple-darwin')).toBeNull();
      expect(resolveCodex(root, 'x86_64-apple-darwin')?.bin).toBe(binPath);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
