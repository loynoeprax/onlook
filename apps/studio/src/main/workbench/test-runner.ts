import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import type {
  DiscoveredTestCase,
  DiscoveredTestFile,
  TestDiscoveryResult,
  TestFrameworkKind,
  TestRunRequest,
  TestStreamEvent,
  VerifyRunResult,
} from '@studio/events';
import { hostExecutable } from '../env/executable.js';
import { runtimeEnvSync, type Env } from '../env/shell-env.js';
import { terminateWindowsTree, windowsLaunch } from '../env/windows.js';
import { withCurrentWindowsPath } from '../env/windows-path.js';
import { canonicalPath } from '../lib/canonical-path.js';
import { setupShell } from '../project-setup/shell.js';
import { getWorkbenchProfile, saveWorkbenchProfile } from './store.js';

type TestStreamListener = (event: TestStreamEvent) => void;

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'out', '.next', '.onlook', 'coverage', 'build', '.turbo', '.cache']);
const MAX_DEPTH = 5;
const MAX_FILES = 200;
const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/;
const TEST_FILE_PATTERN = /^(?:[^\x00-\x1f/\\]+\.(?:test|spec)\.(?:ts|tsx|js|jsx|mjs|cjs)|test-[a-z0-9._-]+\.(?:ts|js|mjs|cjs)|[^\x00-\x1f/\\]+_test\.(?:ts|js|mjs))$/i;

const runningTests = new Map<string, ChildProcess>();
let streamListener: TestStreamListener = () => {};

export function setTestStreamListener(listener: TestStreamListener): void {
  streamListener = listener;
}

function emitStream(event: TestStreamEvent): void {
  streamListener(event);
}

function detectProjectRunner(workspacePath: string): { runner: TestFrameworkKind; typecheckOrTestScript?: string } {
  const pkgPath = join(workspacePath, 'package.json');
  if (!existsSync(pkgPath)) {
    return { runner: 'node-script' };
  }
  try {
    const raw = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
      scripts?: Record<string, string>;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const pm = existsSync(join(workspacePath, 'bun.lock')) || existsSync(join(workspacePath, 'bun.lockb'))
      ? 'bun'
      : existsSync(join(workspacePath, 'pnpm-lock.yaml'))
        ? 'pnpm'
        : existsSync(join(workspacePath, 'yarn.lock'))
          ? 'yarn'
          : 'npm';
    const testCmd = pm === 'npm' ? 'npm test' : `${pm} test`;
    const runTypecheckCmd = `${pm} run typecheck`;
    const scripts = raw.scripts ?? {};
    const deps = { ...raw.dependencies, ...raw.devDependencies };
    const testScript = scripts.test ?? '';
    const hasRealTestScript = Boolean(testScript.trim()) && !/no test specified/i.test(testScript);
    if ('@playwright/test' in deps || 'playwright' in deps || /\bplaywright\b/i.test(testScript)) {
      return { runner: 'playwright', ...(hasRealTestScript ? { typecheckOrTestScript: testCmd } : {}) };
    }
    if ('vitest' in deps || /\bvitest\b/i.test(testScript)) {
      return { runner: 'vitest', ...(hasRealTestScript ? { typecheckOrTestScript: testCmd } : {}) };
    }
    if (/\bbun\s+test\b/i.test(testScript) || pm === 'bun') {
      return { runner: 'bun', ...(hasRealTestScript ? { typecheckOrTestScript: testScript } : {}) };
    }
    if ('jest' in deps || /\bjest\b/i.test(testScript)) {
      return { runner: 'jest', ...(hasRealTestScript ? { typecheckOrTestScript: testCmd } : {}) };
    }
    if (/node\s+--test/.test(testScript)) {
      return { runner: 'node-test', typecheckOrTestScript: testCmd };
    }
    if (hasRealTestScript) {
      return { runner: 'node-script', typecheckOrTestScript: testCmd };
    }
    if (scripts.typecheck && scripts.typecheck.trim() !== 'node --check server.mjs') {
      return { runner: 'node-script', typecheckOrTestScript: runTypecheckCmd };
    }
    return { runner: 'node-script' };
  } catch {
    return { runner: 'unknown' };
  }
}

function fileFrameworkFor(filePath: string, source: string, fallback: TestFrameworkKind): TestFrameworkKind {
  if (/from\s+['"]@playwright\/test['"]|require\(['"]@playwright\/test['"]\)/.test(source)) return 'playwright';
  if (/from\s+['"]vitest['"]|require\(['"]vitest['"]\)/.test(source)) return 'vitest';
  if (/from\s+['"]bun:test['"]/.test(source)) return 'bun';
  if (/from\s+['"]node:test['"]|require\(['"]node:test['"]\)/.test(source)) return 'node-test';
  if (/^test-/i.test(basename(filePath)) && /assert/.test(source)) return 'node-script';
  return fallback;
}

function runnerArgvForFile(filePath: string, framework: TestFrameworkKind): { bin: string; args: string[] } {
  switch (framework) {
    case 'bun':
      return { bin: 'bun', args: ['test', filePath] };
    case 'vitest':
      return { bin: 'npx', args: ['vitest', 'run', filePath] };
    case 'playwright':
      return { bin: 'npx', args: ['playwright', 'test', filePath] };
    case 'jest':
      return { bin: 'npx', args: ['jest', filePath] };
    case 'node-test':
      return { bin: 'node', args: ['--test', filePath] };
    case 'node-script':
    default:
      return { bin: 'node', args: [filePath] };
  }
}

function quoteFileArgForPlatform(filePath: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') {
    return `"${filePath.replace(/["%\r\n]/g, '')}"`;
  }
  return `'${filePath.replace(/'/g, "'\\''")}'`;
}

function commandForFile(filePath: string, framework: TestFrameworkKind, platform: NodeJS.Platform = process.platform): string {
  const quoted = quoteFileArgForPlatform(filePath, platform);
  switch (framework) {
    case 'bun':
      return `bun test ${quoted}`;
    case 'vitest':
      return `npx vitest run ${quoted}`;
    case 'playwright':
      return `npx playwright test ${quoted}`;
    case 'jest':
      return `npx jest ${quoted}`;
    case 'node-test':
      return `node --test ${quoted}`;
    case 'node-script':
    default:
      return `node ${quoted}`;
  }
}

function countAssertions(segment: string): number {
  const matches = segment.match(/\b(?:expect\s*\(|assert(?:\.[a-zA-Z]+)?\s*\()/g);
  return matches ? matches.length : 0;
}

export function parseTestCasesFromSource(
  filePath: string,
  source: string,
  defaultFramework: TestFrameworkKind,
): DiscoveredTestCase[] {
  const framework = fileFrameworkFor(filePath, source, defaultFramework);
  const lines = source.split(/\r?\n/);
  const cases: DiscoveredTestCase[] = [];

  // Strategy A: describe / it / test blocks (bun, vitest, playwright, jest, node:test)
  let currentSuite: string | undefined;
  const suiteStack: { name: string; depth: number }[] = [];
  let braceDepth = 0;

  const describeRe = /^\s*(?:test\.)?describe(?:\.(?:only|skip))?\s*\(\s*(['"`])((?:\\.|(?!\1).)+)\1/;
  const testCallRe = /^\s*(?:it|test)(?:\.(?:only|skip|todo|concurrent|each\([^)]*\)))?\s*\(\s*(['"`])((?:\\.|(?!\1).)+)\1/;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    const descMatch = describeRe.exec(line);
    if (descMatch && descMatch[2]) {
      const name = descMatch[2].replace(/\\(['"`])/g, '$1').trim();
      suiteStack.push({ name, depth: braceDepth });
      currentSuite = name;
    } else {
      const testMatch = testCallRe.exec(line);
      if (testMatch && testMatch[2]) {
        const title = testMatch[2].replace(/\\(['"`])/g, '$1').trim();
        const slice = lines.slice(i, Math.min(lines.length, i + 120)).join('\n');
        const nextTestIdx = slice
          .slice(line.length)
          .search(/\n\s*(?:(?:test\.)?describe|(?:it|test))(?:\.(?:only|skip|todo|concurrent|each\([^)]*\)))?\s*\(/);
        const bodySlice = nextTestIdx >= 0 ? slice.slice(0, line.length + nextTestIdx) : slice;
        cases.push({
          id: `${filePath}:${i + 1}:${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32)}`,
          title,
          ...(currentSuite ? { suite: currentSuite } : {}),
          filePath,
          line: i + 1,
          assertions: countAssertions(bodySlice),
          framework,
        });
      }
    }

    for (const ch of line) {
      if (ch === '{') braceDepth += 1;
      else if (ch === '}') {
        braceDepth = Math.max(0, braceDepth - 1);
        while (suiteStack.length > 0 && braceDepth <= suiteStack[suiteStack.length - 1]!.depth) {
          suiteStack.pop();
        }
        currentSuite = suiteStack[suiteStack.length - 1]?.name;
      }
    }
  }

  if (cases.length > 0) return cases;

  // Strategy B: numbered or labeled section comments in standalone Node assert scripts (e.g. test-calc.mjs)
  const sectionStarts: { lineIndex: number; title: string }[] = [];
  const sectionRe = /^\s*\/\/\s*(?:(\d+[.)]\s+)|(?:Test|Case)\s*:\s*)(.+)$/i;
  for (let i = 0; i < lines.length; i += 1) {
    const match = sectionRe.exec(lines[i] ?? '');
    if (match && match[2]) {
      const title = match[2].trim().replace(/\.$/, '');
      if (title.length >= 3) {
        sectionStarts.push({ lineIndex: i, title });
      }
    }
  }

  for (let s = 0; s < sectionStarts.length; s += 1) {
    const cur = sectionStarts[s]!;
    const endIdx = sectionStarts[s + 1]?.lineIndex ?? lines.length;
    const block = lines.slice(cur.lineIndex, endIdx).join('\n');
    const assertions = countAssertions(block);
    if (assertions > 0) {
      cases.push({
        id: `${filePath}:${cur.lineIndex + 1}:${cur.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32)}`,
        title: cur.title,
        filePath,
        line: cur.lineIndex + 1,
        assertions,
        framework,
      });
    }
  }

  if (cases.length > 0) return cases;

  // Strategy C: fallback single entry when file contains assertions
  const totalAssertions = countAssertions(source);
  if (totalAssertions > 0 || framework !== 'unknown') {
    cases.push({
      id: `${filePath}:1:suite`,
      title: `Run ${basename(filePath)}`,
      filePath,
      line: 1,
      assertions: totalAssertions,
      framework,
    });
  }

  return cases;
}

function collectTestFiles(root: string, dir: string, depth: number, out: string[]): void {
  if (depth > MAX_DEPTH || out.length >= MAX_FILES) return;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (out.length >= MAX_FILES) break;
    if (CONTROL_CHAR_PATTERN.test(entry.name)) continue;
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
      collectTestFiles(root, join(dir, entry.name), depth + 1, out);
    } else if (entry.isFile() && TEST_FILE_PATTERN.test(entry.name)) {
      const rel = relative(root, join(dir, entry.name)).replace(/\\/g, '/');
      if (!CONTROL_CHAR_PATTERN.test(rel)) out.push(rel);
    }
  }
}

export function discoverWorkspaceTests(workspacePath: string): TestDiscoveryResult {
  const scannedAt = new Date().toISOString();
  if (!existsSync(workspacePath)) {
    return {
      workspacePath,
      detectedRunner: 'unknown',
      suggestedCommand: '',
      files: [],
      totalCases: 0,
      scannedAt,
    };
  }

  const { runner: detectedRunner, typecheckOrTestScript } = detectProjectRunner(workspacePath);
  const relPaths: string[] = [];
  collectTestFiles(workspacePath, workspacePath, 0, relPaths);
  relPaths.sort();

  const files: DiscoveredTestFile[] = [];
  let totalCases = 0;

  for (const relPath of relPaths) {
    const absPath = join(workspacePath, relPath);
    let source = '';
    try {
      source = readFileSync(absPath, 'utf8');
    } catch {
      continue;
    }
    const framework = fileFrameworkFor(relPath, source, detectedRunner);
    const cases = parseTestCasesFromSource(relPath, source, framework);
    totalCases += cases.length;
    files.push({
      filePath: relPath,
      framework,
      cases,
      runCommand: commandForFile(relPath, framework),
    });
  }

  const suggestedCommand =
    typecheckOrTestScript ||
    (files.length === 1
      ? files[0]!.runCommand
      : detectedRunner === 'bun'
        ? 'bun test'
        : detectedRunner === 'vitest'
          ? 'npx vitest run'
          : detectedRunner === 'playwright'
            ? 'npx playwright test'
            : detectedRunner === 'node-test'
              ? 'node --test'
              : files[0]?.runCommand ?? '');

  return {
    workspacePath,
    detectedRunner: files[0]?.framework ?? detectedRunner,
    suggestedCommand,
    files,
    totalCases,
    scannedAt,
  };
}

export function parseTestOutputLine(
  line: string,
): { title: string; status: 'passed' | 'failed' | 'skipped'; durationMs?: number } | null {
  const cleaned = line.replace(/\x1b\[[0-9;]*m/g, '').trim();
  if (!cleaned) return null;

  // bun test: (pass) title [1.23ms] | (fail) title | ✓ title [1.23ms] | ✗ title
  const bunTag = /^\((pass|fail|skip)\)\s+(.+?)(?:\s+\[([0-9.]+)\s*ms\])?$/i.exec(cleaned);
  if (bunTag && bunTag[2]) {
    const status = bunTag[1]!.toLowerCase() === 'pass' ? 'passed' : bunTag[1]!.toLowerCase() === 'fail' ? 'failed' : 'skipped';
    const ms = bunTag[3] ? Number.parseFloat(bunTag[3]) : undefined;
    return { title: bunTag[2].trim(), status, ...(ms !== undefined && Number.isFinite(ms) ? { durationMs: ms } : {}) };
  }

  // checkmarks: ✓ / ✔ / ✗ / ✖ / ×
  const symMatch = /^([✓✔✗✖×])\s+(?:\d+\s+)?(.+?)(?:\s+\[?([0-9.]+)\s*ms\]?)?$/.exec(cleaned);
  if (symMatch && symMatch[2]) {
    const isPass = symMatch[1] === '✓' || symMatch[1] === '✔';
    const ms = symMatch[3] ? Number.parseFloat(symMatch[3]) : undefined;
    return {
      title: symMatch[2].trim(),
      status: isPass ? 'passed' : 'failed',
      ...(ms !== undefined && Number.isFinite(ms) ? { durationMs: ms } : {}),
    };
  }

  // TAP: ok 1 - title | not ok 1 - title
  const tapMatch = /^(ok|not ok)\s+\d+\s+-\s+(.+)$/i.exec(cleaned);
  if (tapMatch && tapMatch[2]) {
    return {
      title: tapMatch[2].trim(),
      status: tapMatch[1]!.toLowerCase() === 'ok' ? 'passed' : 'failed',
    };
  }

  return null;
}

function safeRelativeFile(workspacePath: string, candidate: string): string | null {
  if (!candidate || isAbsolute(candidate) || CONTROL_CHAR_PATTERN.test(candidate)) return null;
  const root = resolve(workspacePath);
  const full = resolve(root, candidate);
  const rel = relative(root, full);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return null;
  return rel.replace(/\\/g, '/');
}

function isProcessGroupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function killChildTree(child: ChildProcess): void {
  const pid = child.pid;
  if (!pid || pid <= 1) {
    try {
      child.kill('SIGTERM');
    } catch {
      // Already exited.
    }
    return;
  }
  if (process.platform === 'win32') {
    void terminateWindowsTree(pid).catch(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Already exited.
      }
    });
    return;
  }

  let killedGroup = false;
  try {
    process.kill(-pid, 'SIGTERM');
    killedGroup = true;
  } catch {
    try {
      child.kill('SIGTERM');
    } catch {
      return;
    }
  }

  const escalation = setTimeout(() => {
    if (killedGroup && isProcessGroupAlive(pid)) {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        // Already exited.
      }
    } else if (child.exitCode === null && child.signalCode === null && isPidAlive(pid)) {
      try {
        child.kill('SIGKILL');
      } catch {
        // Already exited.
      }
    }
  }, 2_000);
  escalation.unref();
}

export function stopWorkspaceTest(workspacePath: string): boolean {
  const key = canonicalPath(workspacePath);
  const child = runningTests.get(key);
  if (!child) return false;
  runningTests.delete(key);
  killChildTree(child);
  return true;
}

export function stopAllTests(): void {
  for (const [key, child] of runningTests.entries()) {
    runningTests.delete(key);
    killChildTree(child);
  }
}

const SCAFFOLD_DEFAULT_VERIFY_COMMANDS = new Set([
  '',
  'node --check server.mjs',
  'node --check index.mjs',
  'node --check index.js',
]);

export function isScaffoldDefaultVerifyCommand(cmd: string): boolean {
  return SCAFFOLD_DEFAULT_VERIFY_COMMANDS.has(cmd.trim());
}

export function resolveEffectiveVerifyCommand(
  savedCmd: string,
  suggestedCmd: string,
  hasTsConfig = true,
): { command: string; upgraded: boolean } {
  const saved = savedCmd.trim();
  const suggested = suggestedCmd.trim();
  if (!saved) {
    return {
      command: suggested || 'npx tsc --noEmit',
      upgraded: Boolean(suggested),
    };
  }
  if (
    suggested &&
    suggested !== saved &&
    (isScaffoldDefaultVerifyCommand(saved) || (saved === 'pnpm tsc --noEmit' && !hasTsConfig))
  ) {
    return { command: suggested, upgraded: true };
  }
  return { command: saved, upgraded: false };
}

export async function runWorkspaceTestStream(request: TestRunRequest): Promise<VerifyRunResult> {
  const { workspacePath } = request;
  const key = canonicalPath(workspacePath);
  stopWorkspaceTest(workspacePath);

  const runId = request.runId || randomUUID();
  const profile = getWorkbenchProfile(workspacePath);
  const baseEnv = runtimeEnvSync();
  const execEnv: Env = process.platform === 'win32' ? await withCurrentWindowsPath(baseEnv) : baseEnv;

  let command = request.command?.trim() ?? '';
  let targetFile: string | undefined;
  let directSpawn: { bin: string; args: string[] } | undefined;

  if (request.filePath) {
    const safeRel = safeRelativeFile(workspacePath, request.filePath);
    if (!safeRel || (process.platform === 'win32' && /[%"\r\n]/.test(safeRel))) {
      return {
        ok: false,
        command: request.filePath,
        exitCode: 1,
        durationMs: 0,
        output: `Invalid test file path: ${request.filePath}`,
        ranAt: new Date().toISOString(),
      };
    }
    targetFile = safeRel;
    const discovered = discoverWorkspaceTests(workspacePath);
    const matched = discovered.files.find((f) => f.filePath === safeRel);
    const framework = matched?.framework ?? 'node-script';
    const canonicalFileCmd = matched?.runCommand ?? commandForFile(safeRel, framework);
    if (!command || command === canonicalFileCmd) {
      command = canonicalFileCmd;
      directSpawn = runnerArgvForFile(safeRel, framework);
    }
  }

  if (!command) {
    const discovered = discoverWorkspaceTests(workspacePath);
    const resolved = resolveEffectiveVerifyCommand(
      profile.verifyCommand,
      discovered.suggestedCommand,
      existsSync(join(workspacePath, 'tsconfig.json')),
    );
    command = resolved.command;
    if (resolved.upgraded) {
      saveWorkbenchProfile({ ...profile, verifyCommand: command });
    }
    if (discovered.files.length === 1 && command === discovered.files[0]!.runCommand) {
      const onlyFile = discovered.files[0]!;
      directSpawn = runnerArgvForFile(onlyFile.filePath, onlyFile.framework);
    }
  }

  const started = Date.now();
  let fullOutput = '';
  let stdoutBuf = '';
  let stderrBuf = '';

  emitStream({
    runId,
    workspacePath,
    kind: 'start',
    command,
    ...(targetFile ? { filePath: targetFile } : {}),
    ts: new Date().toISOString(),
  });

  const flushLines = (raw: string, carry: string): string => {
    const combined = carry + raw;
    const parts = combined.split(/\r?\n/);
    const nextCarry = parts.pop() ?? '';
    for (const line of parts) {
      const parsed = parseTestOutputLine(line);
      if (parsed) {
        emitStream({
          runId,
          workspacePath,
          kind: 'case',
          ...(targetFile ? { filePath: targetFile } : {}),
          caseResult: parsed,
          ts: new Date().toISOString(),
        });
      }
    }
    return nextCarry;
  };

  return new Promise<VerifyRunResult>((resolvePromise) => {
    let settled = false;
    let child: ChildProcess | undefined;
    const finish = (exitCode: number, extra?: string) => {
      if (settled) return;
      settled = true;
      if (child !== undefined && runningTests.get(key) === child) {
        runningTests.delete(key);
      }
      clearTimeout(timeoutTimer);
      if (extra) fullOutput = [fullOutput, extra].filter(Boolean).join('\n');
      const durationMs = Date.now() - started;
      const ok = exitCode === 0;
      const output = fullOutput.trim() || (ok ? 'All tests and checks passed with no errors.' : 'Test command failed with no output.');
      emitStream({
        runId,
        workspacePath,
        kind: 'done',
        command,
        ...(targetFile ? { filePath: targetFile } : {}),
        ok,
        exitCode,
        durationMs,
        ts: new Date().toISOString(),
      });
      resolvePromise({
        ok,
        command,
        exitCode,
        durationMs,
        output,
        ranAt: new Date().toISOString(),
      });
    };

    if (directSpawn) {
      const resolvedBin = hostExecutable(directSpawn.bin, workspacePath, execEnv) ?? directSpawn.bin;
      const launch = process.platform === 'win32'
        ? windowsLaunch(resolvedBin, directSpawn.args, execEnv)
        : { bin: resolvedBin, args: directSpawn.args, windowsVerbatimArguments: undefined };
      child = spawn(launch.bin, launch.args, {
        cwd: workspacePath,
        env: execEnv,
        shell: false,
        detached: process.platform !== 'win32',
        ...(launch.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } else {
      const sh = process.platform === 'win32' ? setupShell(workspacePath, execEnv) : undefined;
      child = sh
        ? spawn(sh, ['-c', command], {
            cwd: workspacePath,
            env: execEnv,
            shell: false,
            detached: process.platform !== 'win32',
            stdio: ['ignore', 'pipe', 'pipe'],
          })
        : spawn(command, {
            cwd: workspacePath,
            env: execEnv,
            shell: true,
            detached: process.platform !== 'win32',
            stdio: ['ignore', 'pipe', 'pipe'],
          });
    }

    runningTests.set(key, child);

    const timeoutTimer = setTimeout(() => {
      killChildTree(child);
      finish(124, '\n[Timed out after 90s]');
    }, 90_000);

    child.stdout?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      fullOutput += text;
      stdoutBuf = flushLines(text, stdoutBuf);
      emitStream({
        runId,
        workspacePath,
        kind: 'chunk',
        stream: 'stdout',
        chunk: text,
        ts: new Date().toISOString(),
      });
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      fullOutput += text;
      stderrBuf = flushLines(text, stderrBuf);
      emitStream({
        runId,
        workspacePath,
        kind: 'chunk',
        stream: 'stderr',
        chunk: text,
        ts: new Date().toISOString(),
      });
    });

    child.on('error', (err) => {
      finish(1, err.message);
    });

    child.on('close', (code) => {
      if (stdoutBuf.trim()) {
        const parsed = parseTestOutputLine(stdoutBuf);
        if (parsed) {
          emitStream({
            runId,
            workspacePath,
            kind: 'case',
            ...(targetFile ? { filePath: targetFile } : {}),
            caseResult: parsed,
            ts: new Date().toISOString(),
          });
        }
      }
      finish(typeof code === 'number' ? code : 1);
    });
  });
}
