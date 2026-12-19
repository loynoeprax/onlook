import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  discoverWorkspaceTests,
  parseTestCasesFromSource,
  parseTestOutputLine,
  resolveEffectiveVerifyCommand,
} from './test-runner.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('test-runner discovery & output parsing', () => {
  it('parses describe/it/test suites and numbered node assert scripts accurately', () => {
    const bunSrc = [
      "import { describe, expect, it } from 'bun:test';",
      "describe('Calculator', () => {",
      "  it('adds decimals without drift', () => {",
      '    expect(0.3).toBe(0.3);',
      '    expect(1).toBe(1);',
      '  });',
      '});',
    ].join('\n');
    const bunCases = parseTestCasesFromSource('calc.test.ts', bunSrc, 'bun');
    expect(bunCases).toHaveLength(1);
    expect(bunCases[0]?.suite).toBe('Calculator');
    expect(bunCases[0]?.assertions).toBe(2);
    expect(bunCases[0]?.line).toBe(3);

    const scriptSrc = [
      "import assert from 'node:assert/strict';",
      '// 1. Exact decimal arithmetic',
      'assert.equal(1 + 2, 3);',
      '// 2. Division by zero safety',
      'assert.ok(true);',
      'assert.equal(0, 0);',
    ].join('\n');
    const scriptCases = parseTestCasesFromSource('test-calc.mjs', scriptSrc, 'node-script');
    expect(scriptCases).toHaveLength(2);
    expect(scriptCases[0]?.title).toBe('Exact decimal arithmetic');
    expect(scriptCases[1]?.assertions).toBe(2);
  });

  it('parses streaming pass/fail output lines across runners', () => {
    expect(parseTestOutputLine('(pass) adds decimals [1.25ms]')).toEqual({
      title: 'adds decimals',
      status: 'passed',
      durationMs: 1.25,
    });
    expect(parseTestOutputLine('not ok 2 - handles division by zero')).toEqual({
      title: 'handles division by zero',
      status: 'failed',
    });
    expect(parseTestOutputLine('✓ renders mobile drawer [4.2ms]')).toEqual({
      title: 'renders mobile drawer',
      status: 'passed',
      durationMs: 4.2,
    });
  });

  it('discovers test files inside a temporary workspace', () => {
    const ws = mkdtempSync(join(tmpdir(), 'onlook-test-disc-'));
    tempDirs.push(ws);
    writeFileSync(
      join(ws, 'package.json'),
      JSON.stringify({ name: 'demo', scripts: { typecheck: 'node test-app.mjs' } }),
      'utf8',
    );
    writeFileSync(
      join(ws, 'test-app.mjs'),
      "import assert from 'node:assert/strict';\n// 1. Smoke check\nassert.equal(1, 1);\n",
      'utf8',
    );
    const result = discoverWorkspaceTests(ws);
    expect(result.files).toHaveLength(1);
    expect(result.totalCases).toBe(1);
    expect(result.suggestedCommand).toBe('npm run typecheck');
  });

  it('upgrades stale scaffold verify commands while preserving custom commands', () => {
    expect(resolveEffectiveVerifyCommand('node --check server.mjs', 'npm run typecheck')).toEqual({
      command: 'npm run typecheck',
      upgraded: true,
    });
    expect(resolveEffectiveVerifyCommand('pnpm tsc --noEmit', 'npm test', false)).toEqual({
      command: 'npm test',
      upgraded: true,
    });
    expect(resolveEffectiveVerifyCommand('npm run check:all', 'npm test', false)).toEqual({
      command: 'npm run check:all',
      upgraded: false,
    });
  });
});
