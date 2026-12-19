import { describe, expect, it } from 'bun:test';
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
    const winEnv = { LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local', APPDATA: 'C:\\Users\\dev\\AppData\\Roaming' };
    const win = codexCandidates('win32', 'C:\\Users\\dev', winEnv);
    expect(win).toContain('C:\\Users\\dev\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe');
    expect(win).toContain('C:\\Users\\dev\\.codex\\packages\\standalone\\current\\bin\\codex.exe');
    expect(win).toContain('C:\\Users\\dev\\AppData\\Roaming\\npm\\codex.cmd');

    const mac = codexCandidates('darwin', '/Users/dev', {});
    expect(mac).toContain('/opt/homebrew/bin/codex');
    expect(mac).toContain('/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex');
  });

  it('unwraps a Windows npm .cmd shim to its healthy vendor directory', () => {
    const shimPath = 'C:\\Users\\dev\\AppData\\Roaming\\npm\\codex.cmd';
    const vendorDir = 'C:\\Users\\dev\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\bin';
    const found = resolveHealthyCodexDir(shimPath, 'win32', 'x64', {
      exists: (path) => path === shimPath || path === vendorDir,
      readText: () => NPM_SCRIPT_SHIM,
      isHealthy: (dir) => dir === vendorDir,
    });
    expect(found).toBe(vendorDir);
  });
});
