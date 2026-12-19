import type {
  DiscoveredTestCase,
  DiscoveredTestFile,
  ImageRef,
  ToolCallView,
} from '@studio/events';
import type { MergedVerificationItem } from './specCriteria.js';

export type VerificationStepCategory = 'visual' | 'dom' | 'command' | 'runtime';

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

export function isVerificationToolCall(call: ToolCallView): boolean {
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
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'when', 'only',
  'have', 'has', 'are', 'not', 'via', 'all', 'use', 'keep', 'must', 'should',
  'across', 'under', 'after', 'before', 'without', 'preserve', 'preserves',
  'support', 'zero', 'full', 'core', 'state', 'flow', 'data', 'app', 'run',
  'submit', 'command', 'apply', 'internal', 'code', 'model', 'locked',
]);

function extractTokens(text: string): Set<string> {
  const out = new Set<string>();
  const matches = text.toLowerCase().match(/[a-z0-9_.-]{3,}/g) ?? [];
  for (const raw of matches) {
    const clean = raw.replace(/^[._-]+|[._-]+$/g, '');
    if (clean.length < 3 || STOPWORDS.has(clean)) continue;
    out.add(clean);
  }
  return out;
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
  const caseTokenCache = allCases.map((tc) => ({
    tc,
    tokens: extractTokens(`${tc.suite ?? ''} ${tc.title} ${tc.filePath}`),
  }));

  const byCriterionId: Record<string, DiscoveredTestCase[]> = {};
  let coveredCount = 0;
  const uncoveredIds: string[] = [];

  for (const item of criteria) {
    const itemTokens = extractTokens(item.text);
    const matched: DiscoveredTestCase[] = [];
    if (itemTokens.size > 0) {
      for (const entry of caseTokenCache) {
        let overlap = 0;
        for (const token of itemTokens) {
          if (entry.tokens.has(token)) {
            overlap += 1;
            if (overlap >= 1) break;
          }
        }
        if (overlap >= 1) matched.push(entry.tc);
      }
    }
    byCriterionId[item.id] = matched;
    if (matched.length > 0) coveredCount += 1;
    else uncoveredIds.push(item.id);
  }

  return { byCriterionId, coveredCount, uncoveredIds };
}
