import type {
  DiscoveredTestCase,
  DiscoveredTestFile,
  ImageRef,
  ToolCallView,
} from '@studio/events';
import type { MergedVerificationItem } from './specCriteria.js';

type VerificationStepCategory = 'visual' | 'dom' | 'command' | 'runtime';

export interface AiVerificationStep {
  id: string;
  toolName: string;
  category: VerificationStepCategory;
  title: string;
  detail?: string;
  status: ToolCallView['displayStatus'];
  durationMs?: number;
  startedAt: number;
  images?: readonly ImageRef[];
  output?: string;
  errorMessage?: string;
  consoleErrorCount?: number;
}

const VERIFY_TOOL_NAMES = new Set([
  'capture_frame',
  'evaluate_in_frame',
  'read_frame',
  'list_frames',
  'server_running',
]);

const VERIFY_CMD_PATTERN = /\b(test|vitest|playwright|pytest|jest|mocha|typecheck|tsc|eslint|lint|node\s+--check|cargo\s+test|go\s+test)\b/i;

function bareToolName(name: string): string {
  const parts = name.split('__');
  return parts[parts.length - 1] ?? name;
}

function commandTextFromInput(input: unknown): string {
  if (!input || typeof input !== 'object') return '';
  const rec = input as Record<string, unknown>;
  const raw = rec.command ?? rec.cmd ?? rec.CommandLine ?? rec.script ?? '';
  return typeof raw === 'string' ? raw : '';
}

function isVerificationToolCall(call: ToolCallView): boolean {
  const bare = bareToolName(call.name).toLowerCase();
  if (VERIFY_TOOL_NAMES.has(bare)) return true;
  if (call.kind === 'execute') {
    const cmd = commandTextFromInput(call.input);
    return VERIFY_CMD_PATTERN.test(call.title) || VERIFY_CMD_PATTERN.test(cmd);
  }
  return false;
}

function categoryForCall(call: ToolCallView): VerificationStepCategory {
  const bare = bareToolName(call.name).toLowerCase();
  if (bare === 'capture_frame') return 'visual';
  if (bare === 'evaluate_in_frame' || bare === 'read_frame' || bare === 'list_frames') return 'dom';
  if (bare === 'server_running') return 'runtime';
  return 'command';
}

function extractConsoleErrorCount(result: string | undefined): number | undefined {
  if (!result) return undefined;
  const match = /"errorCount"\s*:\s*(\d+)/.exec(result);
  if (!match || !match[1]) return undefined;
  const n = Number.parseInt(match[1], 10);
  return Number.isFinite(n) ? n : undefined;
}

function detailForCall(call: ToolCallView): string | undefined {
  const cmd = commandTextFromInput(call.input);
  if (cmd) return cmd.trim().slice(0, 140);
  if (call.target) return call.target;
  if (call.input && typeof call.input === 'object') {
    const rec = call.input as Record<string, unknown>;
    const frame = typeof rec.frame_id === 'string' ? rec.frame_id : typeof rec.frameId === 'string' ? rec.frameId : '';
    const expr = typeof rec.expression === 'string' ? rec.expression.replace(/\s+/g, ' ').trim().slice(0, 100) : '';
    if (frame && expr) return `${frame} · ${expr}`;
    if (frame) return frame;
    if (expr) return expr;
  }
  return undefined;
}

export function deriveAiVerificationSteps(toolCalls: readonly ToolCallView[]): AiVerificationStep[] {
  const steps: AiVerificationStep[] = [];
  for (const call of toolCalls) {
    if (!isVerificationToolCall(call)) continue;
    const bare = bareToolName(call.name);
    const detail = detailForCall(call);
    const consoleErrorCount = extractConsoleErrorCount(call.result);
    steps.push({
      id: call.toolCallId,
      toolName: bare,
      category: categoryForCall(call),
      title: call.title || bare,
      ...(detail ? { detail } : {}),
      status: call.displayStatus,
      ...(typeof call.durationMs === 'number' ? { durationMs: call.durationMs } : {}),
      startedAt: call.startedAt,
      ...(call.images && call.images.length > 0 ? { images: call.images } : {}),
      ...(call.result ? { output: call.result } : {}),
      ...(call.errorMessage ? { errorMessage: call.errorMessage } : {}),
      ...(consoleErrorCount !== undefined ? { consoleErrorCount } : {}),
    });
  }
  return steps;
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'when', 'then',
  'must', 'will', 'should', 'keep', 'make', 'does', 'have', 'user', 'users',
  'page', 'view', 'app', 'application', 'component', 'render', 'renders',
  'test', 'tests', 'check', 'checks', 'state', 'data', 'file', 'files',
  'item', 'items', 'action', 'clear', 'inline',
  'only', 'has', 'are', 'not', 'via', 'all', 'use', 'across', 'under',
  'after', 'before', 'without', 'preserve', 'preserves', 'support', 'full',
  'core', 'flow', 'run', 'submit', 'command', 'apply', 'internal', 'code',
  'model', 'locked',
]);

function extractTokens(text: string): Set<string> {
  const out = new Set<string>();
  const matches = text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [];
  for (const token of matches) {
    if (STOPWORDS.has(token)) continue;
    out.add(token);
  }
  return out;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasExplicitCriterionTag(haystack: string, criterionId: string): boolean {
  if (!criterionId) return false;
  const escaped = escapeRegExp(criterionId);
  const pattern = new RegExp(`(?:@spec\\s+${escaped}(?![a-z0-9:_-])|\\[${escaped}\\])`, 'i');
  return pattern.test(haystack);
}

export interface CriteriaCoverageResult {
  byCriterionId: Record<string, DiscoveredTestCase[]>;
  coveredCount: number;
  uncoveredIds: string[];
}

export function computeCriteriaCoverage(
  criteria: readonly MergedVerificationItem[],
  files: readonly DiscoveredTestFile[],
): CriteriaCoverageResult {
  const allCases = files.flatMap((f) => f.cases);
  const caseTokenCache = allCases.map((tc) => {
    const rawText = `${tc.suite ?? ''} ${tc.title} ${tc.filePath}`;
    return {
      tc,
      rawText,
      tokens: extractTokens(rawText),
    };
  });

  const byCriterionId: Record<string, DiscoveredTestCase[]> = {};
  let coveredCount = 0;
  const uncoveredIds: string[] = [];

  for (const item of criteria) {
    const itemTokens = extractTokens(item.text);
    const soleToken = itemTokens.size === 1 ? [...itemTokens][0] : undefined;
    const minRequiredMatches =
      soleToken !== undefined
        ? soleToken.length >= 5
          ? 1
          : Number.POSITIVE_INFINITY
        : 2;

    const matched: DiscoveredTestCase[] = [];
    for (const entry of caseTokenCache) {
      if (hasExplicitCriterionTag(entry.rawText, item.id)) {
        matched.push(entry.tc);
        continue;
      }
      if (itemTokens.size === 0 || !Number.isFinite(minRequiredMatches)) continue;
      let overlap = 0;
      for (const token of itemTokens) {
        if (entry.tokens.has(token)) {
          overlap += 1;
          if (overlap >= minRequiredMatches) break;
        }
      }
      if (overlap >= minRequiredMatches) {
        matched.push(entry.tc);
      }
    }

    byCriterionId[item.id] = matched;
    if (matched.length > 0) coveredCount += 1;
    else uncoveredIds.push(item.id);
  }

  return { byCriterionId, coveredCount, uncoveredIds };
}

/**
 * Returns true only when the command output contains concrete evidence that an
 * automated test runner executed at least one passing test with zero failures.
 * Prevents arbitrary exit-0 commands (like `node --version`) from auto-signing
 * off acceptance criteria.
 */
export function didTestSuiteExecuteAndPass(output: string): boolean {
  const trimmed = output.trim();
  if (!trimmed) return false;

  const failCountMatch =
    /\b(?:fail|failed|failures?)\s*[:=]?\s*([1-9]\d*)\b/iu.exec(trimmed) ??
    /\b([1-9]\d*)\s+fail(?:ed|ing|ures?)?\b/iu.exec(trimmed);
  if (failCountMatch) return false;

  const passSummaryMatch =
    /\b(?:pass|passed)\s+([1-9]\d*)\b/iu.exec(trimmed) ??
    /\b([1-9]\d*)\s+pass(?:ed)?\b/iu.exec(trimmed) ??
    /\bTests:\s+([1-9]\d*)\s+passed\b/iu.exec(trimmed);
  if (passSummaryMatch) return true;

  const passLineMatch = /^\s*(?:[✓✔]|\(pass\)|ok\s+\d+\s+-)/mu.exec(trimmed);
  return passLineMatch !== null;
}
