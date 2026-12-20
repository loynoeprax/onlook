import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  deleteProjectFilePaths,
  modelSelectionFor,
  type AgentConnection,
  type EffortLevel,
  type ModelChoice,
  type PermissionMode,
  type PermissionOption,
  type PromptAttachment,
  type PromptOrigin,
  type StudioEvent,
  type ToolKind,
  type ToolStatus,
  type TurnTokens,
  type WelcomeProject,
} from '@studio/events';
import { isWindows } from '../../env/platform.js';
import { mergeEnv, runtimeEnvSync, type Env } from '../../env/shell-env.js';
import { withCurrentWindowsPath } from '../../env/windows-path.js';
import { readProjectAttachment } from '../../images/store.js';
import { log as makeLog } from '../../log/index.js';
import { stateRoot } from '../../state/root.js';
import type { AgentBackend, BackendState, ModelPick } from '../backend.js';
import { classifyDestructiveGit } from '../destructive-git.js';
import { EventLog } from '../event-log.js';
import type { TurnSummary } from '../event-log.js';
import { buildPromptContent, formatArtifactAttachments, resolveAttachments, splitAttachments } from '../prompt-content.js';
import { toolKind } from '../reduce.js';
import { STUDIO_MCP_SERVER, STUDIO_TOOL_NAMES, STUDIO_TOOLS, type StudioToolName } from '../tool-names.js';
import { StdioRpc, type RpcHandlers } from './rpc.js';

const logger = makeLog('agent-host');

const ACP_TOOL_KINDS: ReadonlySet<string> = new Set(['read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'other']);
const TERMINAL_TOOL_STATUS: ReadonlySet<string> = new Set(['completed', 'failed']);
export const OFFERED_PERMISSION_MODES: readonly PermissionMode[] = ['default', 'acceptEdits', 'auto', 'plan'];

export interface AcpSessionOptions {
  readonly cwd: string;
  readonly bin: string;
  readonly onEvent: (event: StudioEvent) => void;
  readonly onState: (state: BackendState) => void;
  readonly onConnection: (connection: AgentConnection) => void;
  readonly onTurnEnded?: (summary: TurnSummary) => void;
  readonly onTurnStarted?: (turnId: string, origin: PromptOrigin) => void;
  readonly onTurnStalled?: (turnId: string, silentMs: number) => void;
  readonly onEnded?: (end: { reason: 'completed' | 'error' | 'interrupted' | 'max_turns'; durationMs: number; turnCount: number }) => void;
  readonly onExited?: () => void;
  readonly model?: string;
  readonly effort?: EffortLevel;
  readonly permissionMode?: PermissionMode;
  readonly restoredEvents?: readonly StudioEvent[];
  readonly keepRaw?: boolean;
  readonly env?: Env;
  readonly resolveBin?: (env: Env) => string | undefined;
  readonly mcpConnectionFile?: string;
}

export function isAntigravityAuthFailure(detail: string): boolean {
  return /-32000|authentication required|not logged in|unauthenticated|login required|sign[\s-]?in required/i.test(detail);
}

export function isAntigravityMissingFailure(detail: string): boolean {
  return /could not start|ENOENT|not recognized as an internal or external command/i.test(detail);
}

/**
 * Reads SeaOtter's local MCP connection record (`<stateRoot>/mcp.json`) so built-in `agy acp` sessions
 * automatically gain canvas & workbench MCP tools (`list_frames`, `read_frame`, `capture_frame`, `get_living_spec`, etc.).
 * Prefers direct HTTP Bearer mode (zero extra Node bridge process) and falls back to `stdio` when only `stdio` is valid.
 */
export function localAcpMcpServers(connectionFile: string = join(stateRoot(), 'mcp.json')): Record<string, unknown>[] {
  try {
    const raw = readFileSync(connectionFile, 'utf8');
    const parsed = JSON.parse(raw) as {
      url?: unknown;
      token?: unknown;
      stdio?: { command?: unknown; args?: unknown } | null;
    } | null;
    if (!parsed || typeof parsed !== 'object') return [];
    if (
      typeof parsed.url === 'string' &&
      /^https?:\/\//i.test(parsed.url) &&
      typeof parsed.token === 'string' &&
      parsed.token.length > 0
    ) {
      return [
        {
          type: 'http',
          name: 'onlook',
          url: parsed.url,
          headers: [
            { name: 'Authorization', value: `Bearer ${parsed.token}` },
            { name: 'X-SeaOtter-Internal-Acp', value: '1' },
          ],
        },
      ];
    }
    const stdio = parsed.stdio;
    if (
      stdio &&
      typeof stdio === 'object' &&
      typeof stdio.command === 'string' &&
      stdio.command.length > 0 &&
      Array.isArray(stdio.args) &&
      stdio.args.every((arg) => typeof arg === 'string')
    ) {
      return [
        {
          name: 'onlook',
          command: stdio.command,
          args: stdio.args,
          env: [],
        },
      ];
    }
    return [];
  } catch {
    return [];
  }
}

interface AcpConfigOption {
  id?: string;
  name?: string;
  category?: string;
  type?: string;
  currentValue?: string;
  options?: readonly { value?: string; name?: string; description?: string }[];
}

export interface AcpSessionNewResult {
  sessionId?: string;
  configOptions?: readonly AcpConfigOption[];
  modes?: { currentModeId?: string; availableModes?: readonly { id?: string; name?: string }[] };
  models?: { currentModelId?: string; availableModels?: readonly { modelId?: string; name?: string; description?: string }[] };
}

interface AcpUpdate {
  sessionUpdate?: string;
  [key: string]: unknown;
}

interface PendingPermission {
  rpcId: number | string;
  toolCallId: string;
  toolName: string;
  options: readonly PermissionOption[];
}

export function agyModeFor(mode: PermissionMode): string {
  switch (mode) {
    case 'acceptEdits':
      return 'accept-edits';
    case 'auto':
      return 'auto';
    case 'plan':
      return 'plan';
    default:
      return 'default';
  }
}

const STUDIO_TOOL_SET: ReadonlySet<string> = new Set<string>(STUDIO_TOOL_NAMES);

const EXTRA_ONLOOK_MCP_TOOLS: ReadonlySet<string> = new Set([
  'create_github_repo',
  'get_onlook_guide',
  'open_folder',
  'list_projects',
  'open_project',
  'create_project',
  'rename_project',
  'list_tabs',
  'close_tabs',
  'list_project_files',
  'read_project_file',
  'write_project_file',
  'edit_project_file',
  'resize_frame',
  'emote',
  'point_at',
  'park_cursor',
  'show_frame',
  'get_view',
]);

const EXTERNAL_ONLY_STUDIO_LEAVES: ReadonlySet<string> = new Set([
  'open_project',
  'open_folder',
  'create_project',
  'close_tabs',
  'share_canvas_item',
]);

const READ_ONLY_STUDIO_LEAVES: ReadonlySet<string> = new Set([
  'list_frames',
  'list_pages',
  'read_frame',
  'capture_frame',
  'get_project_setup',
  'get_living_spec',
  'get_preview_errors',
  'read_sample',
  'get_onlook_guide',
  'list_projects',
  'list_tabs',
  'list_project_files',
  'read_project_file',
  'get_view',
]);

const AUTO_OUTSIDE_ONLOOK_LEAVES: ReadonlySet<string> = new Set([
  ...READ_ONLY_STUDIO_LEAVES,
  'rename_project',
  'point_at',
  'park_cursor',
  'show_frame',
  'emote',
  'resize_frame',
]);

const SAFE_ACCEPT_EDITS_CMD =
  /^\s*(ls|pwd|cat|head|tail|wc|rg|grep|find|which|node\s+--test|node\s+--check|npm\s+test|npm\s+run\s+(test|typecheck|lint)|bun\s+test|git\s+(status|diff|log|show|branch|rev-parse))\b/;

export interface NormalizedAcpToolCall {
  name: string;
  title: string;
  kind: ToolKind;
  target?: string;
  input?: Record<string, unknown>;
  studioLeaf?: string;
}

function strField(record: Record<string, unknown> | undefined, ...keys: string[]): string | undefined {
  if (record === undefined) return undefined;
  for (const key of keys) {
    const val = record[key];
    if (typeof val === 'string' && val !== '') return val;
  }
  return undefined;
}

function normalizeFileUri(raw: string | undefined): string | undefined {
  if (raw === undefined || raw === '') return undefined;
  if (raw.startsWith('file://')) {
    try {
      return decodeURIComponent(raw.slice('file://'.length));
    } catch {
      return raw.slice('file://'.length);
    }
  }
  return raw;
}

function extractStudioLeaf(rawTitle: string | undefined, obj: Record<string, unknown> | undefined): string | undefined {
  const candidates: string[] = [];
  if (rawTitle !== undefined && rawTitle.trim() !== '') candidates.push(rawTitle.trim());
  const server = strField(obj, 'server', 'serverName');
  const toolField = strField(obj, 'tool', 'toolName', 'name');
  if (toolField !== undefined) {
    if (server !== undefined && /^(?:onlook(?:[-_]studio)?|studio)$/i.test(server.trim())) {
      candidates.push(`mcp__onlook__${toolField.trim()}`);
    } else {
      candidates.push(toolField.trim());
    }
  }

  for (const rawCandidate of candidates) {
    const candidate = rawCandidate.replace(/^(?:\$\s*)?MCP\s+Tool\s*:?\s*/i, '').trim();
    const prefixed =
      /^(?:mcp__[^_]+__|onlook(?:[-_]studio)?\s*[:/.]\s*)([a-zA-Z0-9_]+)$/i.exec(candidate) ??
      /(?:mcp__(?:onlook(?:[-_]studio)?|studio)__|\bonlook(?:[-_]studio)?[:/.]\s*)([a-zA-Z0-9_]+)\b/i.exec(candidate);
    if (prefixed?.[1]) {
      const rawLeaf = prefixed[1];
      const sampleAlias = rawLeaf.replace(/_artifact$/, '_sample');
      if (STUDIO_TOOL_SET.has(sampleAlias)) return sampleAlias;
      if (STUDIO_TOOL_SET.has(rawLeaf) || EXTRA_ONLOOK_MCP_TOOLS.has(rawLeaf)) return rawLeaf;
    }
    const sampleAlias = candidate.replace(/_artifact$/, '_sample');
    if (STUDIO_TOOL_SET.has(sampleAlias)) return sampleAlias;
    if (STUDIO_TOOL_SET.has(candidate) || EXTRA_ONLOOK_MCP_TOOLS.has(candidate)) return candidate;
  }
  return undefined;
}

function extractCommandFromTitle(rawTitle: string | undefined): string | undefined {
  if (rawTitle === undefined) return undefined;
  const trimmed = rawTitle.trim();
  if (trimmed === '' || /^(?:tool|execute|bash|shell|terminal|command|run\s+command)$/i.test(trimmed)) return undefined;
  const stripped = trimmed
    .replace(/^(?:run(?:\s+command)?|execute(?:\s+command)?|terminal|bash|shell)\s*:?\s+/i, '')
    .trim();
  const unquoted = /^`([^`]+)`$/.exec(stripped)?.[1]?.trim() ?? stripped;
  return unquoted !== '' && !/^(?:tool|execute)$/i.test(unquoted) ? unquoted : undefined;
}

function extractPathFromTitle(rawTitle: string | undefined): string | undefined {
  if (rawTitle === undefined) return undefined;
  const trimmed = rawTitle.trim();
  if (trimmed === '' || /^(?:tool|read|edit|write|delete|create|file|read\s+file|edit\s+file|write\s+file|delete\s+file)$/i.test(trimmed)) {
    return undefined;
  }
  const backticked = /`([^`]+)`/.exec(trimmed)?.[1]?.trim();
  if (backticked && (/[\\/]/.test(backticked) || /\.[a-zA-Z0-9]{1,10}$/.test(backticked))) {
    return normalizeFileUri(backticked);
  }
  const stripped = trimmed
    .replace(/^(?:read|view|open|edit|write|create|update|modify|patch|delete|remove)(?:\s+file)?\s*:?\s+/i, '')
    .replace(/\s+\(lines?\s+\d+.*$/i, '')
    .replace(/^['"`]|['"`]$/g, '')
    .trim();
  if (stripped === '' || /\s/.test(stripped) || /^(?:tool|file)$/i.test(stripped)) return undefined;
  return normalizeFileUri(stripped);
}

export function normalizeAcpToolCall(
  rawTitle: string | undefined,
  rawKind: string | undefined,
  rawInput: unknown,
): NormalizedAcpToolCall {
  const obj =
    rawInput !== null && rawInput !== undefined && typeof rawInput === 'object' && !Array.isArray(rawInput)
      ? (rawInput as Record<string, unknown>)
      : undefined;

  const studioLeaf = extractStudioLeaf(rawTitle, obj);
  if (studioLeaf !== undefined) {
    const nestedArgs =
      obj !== undefined &&
      typeof obj['arguments'] === 'object' &&
      obj['arguments'] !== null &&
      !Array.isArray(obj['arguments'])
        ? (obj['arguments'] as Record<string, unknown>)
        : undefined;
    const normalizedInput = nestedArgs !== undefined ? { ...nestedArgs, ...obj } : obj;
    const studioName = `mcp__${STUDIO_MCP_SERVER}__${studioLeaf}`;
    const mcpKind: ToolKind =
      typeof rawKind === 'string' && ACP_TOOL_KINDS.has(rawKind) && rawKind !== 'other'
        ? (rawKind as ToolKind)
        : toolKind(studioName);
    const mcpTarget = strField(normalizedInput, 'file_path', 'path', 'url', 'frame_id', 'task_id', 'page_id');
    return {
      name: studioName,
      title: rawTitle && rawTitle !== 'tool' ? rawTitle : studioLeaf.replace(/_/g, ' '),
      kind: mcpKind,
      ...(mcpTarget === undefined ? {} : { target: mcpTarget }),
      ...(normalizedInput === undefined ? {} : { input: normalizedInput }),
      studioLeaf,
    };
  }

  const baseKind: ToolKind = typeof rawKind === 'string' && ACP_TOOL_KINDS.has(rawKind) ? (rawKind as ToolKind) : 'other';
  const rawCmd = obj?.['command'] ?? obj?.['CommandLine'] ?? obj?.['cmd'];

  if (baseKind === 'execute' || typeof rawCmd === 'string') {
    const command = (typeof rawCmd === 'string' && rawCmd !== '' ? rawCmd : undefined) ?? extractCommandFromTitle(rawTitle);
    const description = strField(obj, 'toolSummary', 'description');
    return {
      name: 'Bash',
      kind: 'execute',
      title: rawTitle || command || 'Run command',
      ...(command !== undefined ? { target: command } : {}),
      input: {
        ...obj,
        ...(command !== undefined ? { command } : {}),
        ...(description !== undefined ? { description } : {}),
      },
    };
  }

  if (baseKind === 'read') {
    const filePath = normalizeFileUri(strField(obj, 'file_path', 'path', 'Path', 'TargetFile', 'uri')) ?? extractPathFromTitle(rawTitle);
    return {
      name: 'Read',
      kind: 'read',
      title: rawTitle || filePath || 'Read file',
      ...(filePath !== undefined ? { target: filePath } : {}),
      input: {
        ...obj,
        ...(filePath !== undefined ? { file_path: filePath } : {}),
      },
    };
  }

  if (baseKind === 'edit') {
    const filePath = normalizeFileUri(strField(obj, 'file_path', 'path', 'Path', 'TargetFile', 'uri')) ?? extractPathFromTitle(rawTitle);
    const name = /\b(write|create)\b/i.test(rawTitle ?? '') ? 'Write' : 'Edit';
    return {
      name,
      kind: 'edit',
      title: rawTitle || filePath || 'Edit file',
      ...(filePath !== undefined ? { target: filePath } : {}),
      input: {
        ...obj,
        ...(filePath !== undefined ? { file_path: filePath } : {}),
      },
    };
  }

  if (baseKind === 'delete') {
    const filePath = normalizeFileUri(strField(obj, 'file_path', 'path', 'Path', 'TargetFile', 'uri')) ?? extractPathFromTitle(rawTitle);
    return {
      name: 'Delete',
      kind: 'delete',
      title: rawTitle || filePath || 'Delete file',
      ...(filePath !== undefined ? { target: filePath } : {}),
      input: {
        ...obj,
        ...(filePath !== undefined ? { file_path: filePath } : {}),
      },
    };
  }

  if (baseKind === 'search') {
    const fallbackPattern =
      rawTitle && rawTitle !== 'tool' && rawTitle !== 'search'
        ? rawTitle.replace(/^(?:search|grep|find)\s*:?\s+/i, '').trim() || rawTitle
        : undefined;
    const pattern = strField(obj, 'pattern', 'query', 'Query', 'Pattern') ?? fallbackPattern;
    return {
      name: 'Grep',
      kind: 'search',
      title: rawTitle || pattern || 'Search',
      ...(pattern !== undefined ? { target: pattern } : {}),
      input: {
        ...obj,
        ...(pattern !== undefined ? { pattern } : {}),
      },
    };
  }

  if (baseKind === 'fetch') {
    const fallbackUrl =
      rawTitle && rawTitle !== 'tool' && rawTitle !== 'fetch'
        ? rawTitle.replace(/^(?:fetch|get|open)\s*:?\s+/i, '').trim() || rawTitle
        : undefined;
    const url = strField(obj, 'url', 'Url', 'uri') ?? fallbackUrl;
    return {
      name: 'WebFetch',
      kind: 'fetch',
      title: rawTitle || url || 'Fetch URL',
      ...(url !== undefined ? { target: url } : {}),
      input: {
        ...obj,
        ...(url !== undefined ? { url } : {}),
      },
    };
  }

  return {
    name: rawTitle && rawTitle !== 'tool' ? rawTitle : (rawKind || 'tool'),
    title: rawTitle || rawKind || 'tool',
    kind: baseKind,
    ...(obj === undefined ? {} : { input: obj }),
  };
}

function isAutoApprovedStudioLeaf(leaf: string): boolean {
  if (STUDIO_TOOL_SET.has(leaf)) {
    return STUDIO_TOOLS[leaf as StudioToolName].approval === 'auto';
  }
  return AUTO_OUTSIDE_ONLOOK_LEAVES.has(leaf);
}

function commandOf(normalized: NormalizedAcpToolCall): string {
  const fromInput = normalized.input?.['command'];
  if (typeof fromInput === 'string' && fromInput !== '') return fromInput;
  return normalized.target ?? '';
}

function isSafeAcceptEditsCommand(command: string): boolean {
  if (command.trim() === '') return false;
  if (/[;&|><`$\r\n]/.test(command)) return false;
  if (!SAFE_ACCEPT_EDITS_CMD.test(command)) return false;
  if (classifyDestructiveGit(command) !== undefined) return false;
  if (/^\s*git\s+branch\b.*\s(?:-[dDmMf]|--(?:delete|move|force))\b/.test(command)) return false;
  if (/^\s*find\b.*\s-(?:delete|exec|execdir|ok|okdir)\b/.test(command)) return false;
  return true;
}

function isDangerousRecursiveRm(command: string): boolean {
  if (!/\brm\s+(?:-[a-zA-Z]*[rR][a-zA-Z]*\s+|.*--recursive\b)/.test(command)) return false;
  for (const segment of command.split(/[;&|\r\n]+/)) {
    const tokens = segment
      .trim()
      .split(/\s+/)
      .map((tok) => tok.replace(/^['"]|['"]$/g, ''))
      .filter((tok) => tok !== '');
    const rmIdx = tokens.findIndex((tok) => tok === 'rm' || tok.endsWith('/rm'));
    if (rmIdx === -1) continue;
    const afterRm = tokens.slice(rmIdx + 1);
    const hasRecursive = afterRm.some((tok) => /^-[a-zA-Z]*[rR]/.test(tok) || tok === '--recursive');
    if (!hasRecursive) continue;
    for (const arg of afterRm) {
      if (arg === '--') continue;
      if (arg.startsWith('-')) continue;
      if (
        arg === '/' ||
        arg === '/.' ||
        arg === '/..' ||
        /^\/\*+$/.test(arg) ||
        arg === '..' ||
        arg.startsWith('../') ||
        arg.startsWith('..\\') ||
        /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(arg) ||
        arg === '~' ||
        arg.startsWith('~/') ||
        arg === '$HOME' ||
        arg.startsWith('$HOME/') ||
        arg.startsWith('${HOME}')
      ) {
        return true;
      }
    }
  }
  return false;
}

function resolveWithExistingAncestor(targetPath: string): string {
  const abs = resolve(targetPath);
  const missing: string[] = [];
  let cursor = abs;
  while (!existsSync(cursor)) {
    const parent = dirname(cursor);
    if (parent === cursor) break;
    missing.unshift(cursor.slice(parent.length + (parent.endsWith(sep) ? 0 : 1)));
    cursor = parent;
  }
  let base = cursor;
  try {
    base = realpathSync(cursor);
  } catch {
    base = resolve(cursor);
  }
  return missing.length === 0 ? base : resolve(base, ...missing);
}

function isSensitiveMutationPath(pathText: string): boolean {
  const normalized = pathText.replace(/\\/g, '/');
  if (/(?:^|\/)\.git(?:\/|$)/i.test(normalized)) return true;
  if (/(?:^|\/)\.ssh(?:\/|$)/i.test(normalized)) return true;
  if (/(?:^|\/)authorized_keys$/i.test(normalized)) return true;
  if (/(?:^|\/)\.(?:npmrc|pypirc|zshrc|bashrc|bash_profile|zprofile)$/i.test(normalized)) return true;
  if (/(?:^|\/)\.env(?:\.[^/]*)?$/i.test(normalized)) return true;
  if (/^\/Applications(?:\/|$)/i.test(normalized)) return true;
  if (/\.app(?:\/|$)/i.test(normalized)) return true;
  return false;
}

function isSafeWorkspaceMutationPath(
  rawPath: string | undefined,
  workspaceRoot: string | undefined,
  allowRoot = false,
): boolean {
  if (!rawPath || !workspaceRoot) return false;
  const trimmed = normalizeFileUri(rawPath.trim());
  if (!trimmed || trimmed.includes('\0')) return false;
  if (/^(?:~(?:[\\/]|$)|\$HOME(?:[\\/]|$)|\$\{HOME\})/i.test(trimmed)) return false;
  if (isSensitiveMutationPath(trimmed)) return false;

  const rootResolved = resolveWithExistingAncestor(workspaceRoot);
  const candidateResolved = isAbsolute(trimmed)
    ? resolveWithExistingAncestor(trimmed)
    : resolveWithExistingAncestor(join(rootResolved, trimmed));
  if (isSensitiveMutationPath(candidateResolved)) return false;

  const rel = relative(rootResolved, candidateResolved);
  if (rel === '') return allowRoot;
  return !rel.startsWith('..') && !isAbsolute(rel);
}

function extractMutationPaths(normalized: NormalizedAcpToolCall): string[] {
  const found: string[] = [];
  const push = (val: unknown): void => {
    if (typeof val === 'string' && val.trim() !== '') found.push(val.trim());
    else if (Array.isArray(val)) {
      for (const item of val) {
        if (typeof item === 'string' && item.trim() !== '') found.push(item.trim());
      }
    }
  };
  const input = normalized.input;
  if (input) {
    for (const key of ['file_path', 'path', 'target', 'TargetFile', 'destination', 'source', 'from', 'to', 'paths', 'file_paths']) {
      push(input[key]);
    }
  }
  if (found.length === 0 && normalized.target) push(normalized.target);
  return found;
}

function isLoopbackFetchUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
  } catch {
    return false;
  }
}

function fetchUrlOf(normalized: NormalizedAcpToolCall): string | undefined {
  return (
    strField(normalized.input, 'url', 'Url', 'uri', 'endpoint') ??
    normalized.target
  );
}

function isDangerousShellCommand(command: string): boolean {
  if (command.trim() === '') return false;
  if (classifyDestructiveGit(command) !== undefined) return true;
  if (isDangerousRecursiveRm(command)) return true;
  if (/\|\s*(?:sudo\s+)?(?:sh|bash|zsh|dash|ksh|fish|pwsh|powershell|python3?|perl|ruby)\b/i.test(command)) return true;
  if (/\b(?:python3?|perl|ruby)\s+-c\b/i.test(command)) return true;
  if (/\b(?:npm|pnpm|yarn|bun)\s+publish\b/i.test(command)) return true;
  if (/\bgh\s+repo\s+delete\b/i.test(command)) return true;
  if (/\bgit\s+push\b/i.test(command)) return true;
  if (/\bsudo\b/i.test(command)) return true;
  if (/\/Applications(?:\/|$)/i.test(command)) return true;
  if (/\.app(?:\/|\b)/i.test(command)) return true;
  if (/~\/(?:\.ssh|\.zshrc|\.bashrc|\.bash_profile|\.zprofile|Library\/)/i.test(command)) return true;
  return false;
}

export function shouldAutoApproveAcpPermission(
  mode: PermissionMode,
  normalized: NormalizedAcpToolCall,
  workspaceRoot?: string,
): boolean {
  if (mode === 'plan' || mode === 'read-only') {
    if (normalized.studioLeaf !== undefined) {
      return READ_ONLY_STUDIO_LEAVES.has(normalized.studioLeaf);
    }
    return normalized.kind === 'read' || normalized.kind === 'search' || normalized.kind === 'think';
  }

  if (normalized.studioLeaf !== undefined) {
    if (EXTERNAL_ONLY_STUDIO_LEAVES.has(normalized.studioLeaf)) return false;
    if (isAutoApprovedStudioLeaf(normalized.studioLeaf)) {
      return mode === 'default' || mode === 'acceptEdits' || mode === 'auto';
    }
    if (mode !== 'auto') return false;
    return true;
  }

  if (mode === 'acceptEdits') {
    if (normalized.kind === 'read' || normalized.kind === 'search' || normalized.kind === 'think') {
      return true;
    }
    if (normalized.kind === 'fetch') {
      return isLoopbackFetchUrl(fetchUrlOf(normalized));
    }
    if (normalized.kind === 'edit' || normalized.kind === 'move') {
      const paths = extractMutationPaths(normalized);
      return paths.length > 0 && paths.every((p) => isSafeWorkspaceMutationPath(p, workspaceRoot));
    }
    if (normalized.kind === 'execute') {
      const cmd = commandOf(normalized);
      return isSafeAcceptEditsCommand(cmd) && !isDangerousShellCommand(cmd);
    }
    return false;
  }

  if (mode === 'auto') {
    if (normalized.kind === 'read' || normalized.kind === 'search' || normalized.kind === 'think') {
      return true;
    }
    if (normalized.kind === 'fetch') {
      return isLoopbackFetchUrl(fetchUrlOf(normalized));
    }
    if (normalized.kind === 'edit' || normalized.kind === 'move' || normalized.kind === 'delete') {
      const paths = extractMutationPaths(normalized);
      return paths.length > 0 && paths.every((p) => isSafeWorkspaceMutationPath(p, workspaceRoot));
    }
    const command = commandOf(normalized);
    if (normalized.kind === 'execute' || command !== '') {
      if (command.trim() === '') return false;
      return !isDangerousShellCommand(command);
    }
    return false;
  }

  return false;
}

export function effortLevelsFromAcp(created: AcpSessionNewResult): EffortLevel[] {
  const thoughtOption = created.configOptions?.find((option) => option.id === 'thought_level');
  if (!thoughtOption?.options) return [];
  return thoughtOption.options
    .map((item) => item.value)
    .filter((value): value is EffortLevel => typeof value === 'string' && value.length > 0);
}

export function parseAcpModels(created: AcpSessionNewResult): ModelChoice[] {
  const supportedEffortLevels = effortLevelsFromAcp(created);
  const catalog = created.configOptions?.find((option) => option.id === 'model');
  if (catalog?.options !== undefined && catalog.options.length > 0) {
    return catalog.options
      .filter((option): option is { value: string; name?: string; description?: string } => typeof option.value === 'string')
      .map((option) => ({
        value: option.value,
        displayName: option.name ?? option.value,
        ...(option.description === undefined ? {} : { description: option.description }),
        ...(supportedEffortLevels.length === 0 ? {} : { supportedEffortLevels }),
      }));
  }
  return (created.models?.availableModels ?? [])
    .filter((model): model is { modelId: string; name?: string; description?: string } => typeof model.modelId === 'string')
    .map((model) => ({
      value: model.modelId,
      displayName: model.name ?? model.modelId,
      ...(model.description === undefined ? {} : { description: model.description }),
    }));
}

function textOfContent(content: unknown): string {
  if (typeof content === 'string') return content;
  const one = (entry: unknown): string => {
    const block = entry as { type?: unknown; text?: unknown } | null;
    return block?.type === 'text' && typeof block.text === 'string' ? block.text : '';
  };
  if (Array.isArray(content)) return content.map(one).filter((part) => part !== '').join('\n');
  return one(content);
}

function tokensFrom(usage: unknown, held: { used?: number; size?: number }): TurnTokens | undefined {
  const record = usage as Record<string, unknown> | null | undefined;
  const input = typeof record?.['inputTokens'] === 'number' ? record['inputTokens'] : undefined;
  const output = typeof record?.['outputTokens'] === 'number' ? record['outputTokens'] : undefined;
  const total = typeof record?.['totalTokens'] === 'number' ? record['totalTokens'] : undefined;
  const reasoning = typeof record?.['thoughtTokens'] === 'number' ? record['thoughtTokens'] : undefined;
  const cached = typeof record?.['cachedReadTokens'] === 'number' ? record['cachedReadTokens'] : undefined;
  if (input === undefined && output === undefined && total === undefined && held.used === undefined) return undefined;
  return {
    ...(input === undefined ? {} : { input }),
    ...(cached === undefined ? {} : { cachedInput: cached }),
    ...(output === undefined ? {} : { output }),
    ...(reasoning === undefined ? {} : { reasoningOutput: reasoning }),
    ...(total === undefined ? {} : { total }),
    ...(held.used === undefined ? {} : { context: held.used }),
    ...(held.size === undefined ? {} : { contextWindow: held.size }),
  };
}

/**
 * Native Antigravity (`agy acp --stdio`) backend implementing Onlook's `AgentBackend` contract.
 * Speaks structured ACP JSON-RPC 2.0: streaming text, reasoning deltas, tool cards, effort levels,
 * permission modes (`default` / `accept-edits` / `plan`), and permission approvals.
 */
export class AcpSession implements AgentBackend {
  readonly id = `p${Date.now().toString(36)}`;
  readonly harness = 'acp' as const;
  readonly cwd: string;
  readonly midTurn = 'refuse' as const;

  private readonly log: EventLog;
  private readonly opts: AcpSessionOptions;
  private peer?: StdioRpc;
  private sessionId?: string;
  private streaming = false;
  private model?: string;
  private effort?: EffortLevel;
  private mode: PermissionMode;
  private readonly permissions = new Map<string, PendingPermission>();
  private readonly openTools = new Map<
    string,
    {
      name: string;
      title: string;
      kind: ToolKind;
      target?: string;
      input?: Record<string, unknown>;
      startedAt: number;
      status: ToolStatus;
    }
  >();
  private readonly blocks = new Map<'text' | 'thinking', { blockId: string; text: string }>();
  private contextWindow: { used?: number; size?: number } = {};
  private turnCostUsd?: number;
  private lastTurn?: { id: string };
  private closed = false;

  constructor(options: AcpSessionOptions) {
    this.opts = options;
    this.cwd = options.cwd;
    this.model = options.model;
    this.effort = options.effort;
    this.mode = options.permissionMode && OFFERED_PERMISSION_MODES.includes(options.permissionMode)
      ? options.permissionMode
      : 'default';
    this.log = new EventLog({
      sessionId: this.id,
      cwd: options.cwd,
      emit: options.onEvent,
      keepRaw: options.keepRaw ?? false,
      onTurnStarted: options.onTurnStarted,
      onTurnStalled: options.onTurnStalled,
    });
  }

  restoreTranscript(): void {
    if (this.opts.restoredEvents !== undefined && this.opts.restoredEvents.length > 0) {
      this.log.restore(this.opts.restoredEvents);
    }
  }

  get storedRows(): number {
    return this.log.storedRows;
  }

  get events(): readonly StudioEvent[] {
    return this.log.events;
  }

  get isRestoringTranscript(): boolean {
    return this.log.isRestoringTranscript;
  }

  get lastSeq(): number {
    return this.log.lastSeq;
  }

  get isStreaming(): boolean {
    return this.streaming;
  }

  get isTurnLive(): boolean {
    return this.log.isTurnLive;
  }

  get needsAttention(): boolean {
    return this.permissions.size > 0;
  }

  get turnWaitedMs(): number {
    return this.log.turnWaitedMs;
  }

  get questionParkedSince(): number | undefined {
    return this.log.questionParkedSince;
  }

  eventsSince(sinceSeq?: number): StudioEvent[] {
    return this.log.since(sinceSeq);
  }

  welcome(workspace: WelcomeProject): void {
    this.log.push({ type: 'session.welcome', workspace });
  }

  open(): void {
    void this.connect();
  }

  private publishState(): void {
    this.opts.onState({
      isStreaming: this.streaming,
      midTurn: 'refuse',
      needsAttention: this.permissions.size > 0,
      isTurnLive: this.log.isTurnLive,
      turnWaitedMs: this.log.turnWaitedMs,
    });
  }

  private async connect(): Promise<void> {
    const stderrLines: string[] = [];
    const handlers: RpcHandlers = {
      onNotification: (method, params) => this.onNotification(method, params),
      onRequest: (id, method, params) => this.onRequest(id, method, params),
      onExit: (code) => {
        if (this.closed) return;
        const stderrSummary = stderrLines.join('\n');
        const status = isAntigravityAuthFailure(stderrSummary) ? 'unauthenticated' : 'error';
        this.opts.onConnection({
          status,
          harness: 'antigravity',
          detail: `agy acp exited (${String(code ?? 'signal')})`,
        });
        this.opts.onExited?.();
        this.endTurn('error', 'the Antigravity agent process exited');
      },
      onStderr: (text) => {
        if (stderrLines.length < 16) stderrLines.push(text.slice(0, 500));
        logger.debug('agy acp stderr', { text: text.slice(0, 500) });
      },
    };

    const rawBaseEnv = mergeEnv(this.opts.env ?? runtimeEnvSync());
    const baseEnv: Env = { ...rawBaseEnv };
    delete baseEnv['ELECTRON_RUN_AS_NODE'];
    delete baseEnv['ELECTRON_NO_ASAR'];
    baseEnv['AGY_NO_AUTO_UPDATE'] = '1';
    baseEnv['NO_UPDATE_NOTIFIER'] = '1';
    baseEnv['npm_config_update_notifier'] = 'false';
    const env = isWindows() ? await withCurrentWindowsPath(baseEnv) : baseEnv;
    if (this.closed) return;
    const bin = this.opts.resolveBin?.(env) ?? this.opts.bin;

    const peer = new StdioRpc(
      bin,
      ['acp', '--stdio'],
      { cwd: this.cwd, env, deadlineMs: 120_000 },
      handlers,
    );
    this.peer = peer;

    try {
      await peer.request('initialize', {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: { name: 'seaotter', version: '2.0.0' },
      });

      const mcpServers = localAcpMcpServers(this.opts.mcpConnectionFile);
      let created: AcpSessionNewResult;
      try {
        created = (await peer.request('session/new', { cwd: this.cwd, mcpServers })) as AcpSessionNewResult;
      } catch (sessionErr) {
        const errMsg = sessionErr instanceof Error ? sessionErr.message : String(sessionErr);
        if (mcpServers.length === 0 || isAntigravityAuthFailure(errMsg) || peer.isClosed) {
          throw sessionErr;
        }
        logger.warn('agy acp rejected mcpServers payload; retrying session/new without MCP servers', { error: errMsg });
        created = (await peer.request('session/new', { cwd: this.cwd, mcpServers: [] })) as AcpSessionNewResult;
      }
      if (this.closed) return;
      this.sessionId = created.sessionId;
      const advertised = parseAcpModels(created);
      const currentModel = created.configOptions?.find((option) => option.id === 'model')?.currentValue
        ?? created.models?.currentModelId;
      const currentEffort = created.configOptions?.find((option) => option.id === 'thought_level')?.currentValue as EffortLevel | undefined;

      this.model = this.model ?? currentModel;
      if (this.model !== undefined && this.model !== currentModel) {
        const picked = await this.selectModel(this.model);
        if (!picked && currentModel !== undefined) this.model = currentModel;
      }

      this.effort = this.effort ?? currentEffort;
      if (this.effort !== undefined && this.effort !== currentEffort) {
        await this.selectEffort(this.effort);
      }

      if (this.mode !== 'default') {
        const applied = await this.selectMode(this.mode);
        if (!applied) this.mode = 'default';
      }

      this.log.push({
        type: 'session.started',
        cwd: this.cwd,
        harnessId: 'antigravity',
        ...(this.model === undefined ? {} : { modelSelection: modelSelectionFor(this.opts.model, this.model) }),
        ...(created.sessionId === undefined ? {} : { sdkSessionId: created.sessionId }),
      });
      this.log.push({
        type: 'session.settings',
        ...(advertised.length === 0 ? {} : { models: advertised }),
        ...(this.model === undefined ? {} : { modelSelection: modelSelectionFor(this.opts.model, this.model) }),
        ...(this.effort === undefined ? {} : { effort: this.effort }),
        permissionModes: [...OFFERED_PERMISSION_MODES],
        permissionMode: this.mode,
      });
      this.opts.onConnection({ status: 'ok', harness: 'antigravity' });
      this.publishState();
    } catch (error) {
      if (this.closed) return;
      const message = error instanceof Error ? error.message : String(error);
      const combined = [message, ...stderrLines].join('\n');
      logger.warn('agy acp did not connect', { error: message });
      const missing = isAntigravityMissingFailure(combined);
      const unauth = !missing && isAntigravityAuthFailure(combined);
      const status = missing ? 'cli_missing' : unauth ? 'unauthenticated' : 'error';
      this.log.push({
        type: 'session.error',
        message,
        code: missing ? 'cli_missing' : unauth ? 'credential_rejected' : 'unknown',
      });
      this.opts.onConnection({ status, harness: 'antigravity', detail: message });
      this.opts.onExited?.();
    }
  }

  private onNotification(method: string, params: unknown): void {
    if (method !== 'session/update') {
      this.log.noteUnmapped(method);
      return;
    }
    const frame = params as { update?: AcpUpdate } | null;
    const update = frame?.update;
    if (update === undefined) return;
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
        this.appendBlock('text', textOfContent(update['content']));
        return;
      case 'agent_thought_chunk':
        this.appendBlock('thinking', textOfContent(update['content']));
        return;
      case 'tool_call':
        this.startTool(update);
        return;
      case 'tool_call_update':
        this.updateTool(update);
        return;
      case 'usage_update': {
        const used = typeof update['used'] === 'number' ? update['used'] : undefined;
        const size = typeof update['size'] === 'number' ? update['size'] : undefined;
        this.contextWindow = { ...(used === undefined ? {} : { used }), ...(size === undefined ? {} : { size }) };
        const cost = update['cost'] as { amount?: unknown } | undefined;
        if (typeof cost?.amount === 'number') this.turnCostUsd = cost.amount;
        return;
      }
      default:
        return;
    }
  }

  private appendBlock(kind: 'text' | 'thinking', text: string): void {
    if (text === '') return;
    if (kind === 'text') this.closeBlock('thinking');
    let block = this.blocks.get(kind);
    if (block === undefined) {
      block = { blockId: this.log.openBlock(kind, kind), text: '' };
      this.blocks.set(kind, block);
      this.log.push({ type: kind === 'text' ? 'text.start' : 'thinking.start', blockId: block.blockId });
    }
    block.text += text;
    this.log.push({ type: kind === 'text' ? 'text.delta' : 'thinking.delta', blockId: block.blockId, delta: text });
  }

  private closeBlock(kind: 'text' | 'thinking'): void {
    const block = this.blocks.get(kind);
    if (block === undefined) return;
    this.log.push(
      kind === 'text'
        ? { type: 'text.end', blockId: block.blockId, text: block.text }
        : { type: 'thinking.end', blockId: block.blockId, text: block.text },
    );
    this.log.closeBlock(kind);
    this.blocks.delete(kind);
  }

  private closeBlocks(): void {
    this.closeBlock('thinking');
    this.closeBlock('text');
  }

  private startTool(update: AcpUpdate): void {
    const toolCallId = typeof update['toolCallId'] === 'string' ? update['toolCallId'] : undefined;
    if (toolCallId === undefined) return;
    const rawTitle = typeof update['title'] === 'string' ? update['title'] : undefined;
    const rawKind = typeof update['kind'] === 'string' ? update['kind'] : undefined;
    const rawInput = update['rawInput'] ?? update['input'];
    const normalized = normalizeAcpToolCall(rawTitle, rawKind, rawInput);
    const status = this.statusOf(update['status']);

    const existing = this.openTools.get(toolCallId);
    if (existing !== undefined) {
      const nextName = existing.name === 'tool' && normalized.name !== 'tool' ? normalized.name : existing.name;
      const nextKind = existing.kind === 'other' && normalized.kind !== 'other' ? normalized.kind : existing.kind;
      const nextTitle = rawTitle !== undefined && rawTitle !== 'tool' ? normalized.title : existing.title;
      const nextTarget = normalized.target ?? existing.target;
      const nextInput =
        normalized.input !== undefined ? { ...existing.input, ...normalized.input } : existing.input;
      this.openTools.set(toolCallId, {
        ...existing,
        name: nextName,
        kind: nextKind,
        title: nextTitle,
        ...(nextTarget === undefined ? {} : { target: nextTarget }),
        ...(nextInput === undefined ? {} : { input: nextInput }),
        status,
      });
      this.log.push({
        type: 'tool.update',
        toolCallId,
        status,
        title: nextTitle,
        ...(nextTarget === undefined ? {} : { target: nextTarget }),
        ...(nextInput === undefined ? {} : { input: nextInput }),
      });
      return;
    }

    this.openTools.set(toolCallId, {
      name: normalized.name,
      title: normalized.title,
      kind: normalized.kind,
      ...(normalized.target === undefined ? {} : { target: normalized.target }),
      ...(normalized.input === undefined ? {} : { input: normalized.input }),
      startedAt: Date.now(),
      status,
    });
    this.log.push({
      type: 'tool.start',
      toolCallId,
      name: normalized.name,
      kind: normalized.kind,
      title: normalized.title,
      ...(normalized.target === undefined ? {} : { target: normalized.target }),
      status,
      source: 'assistant',
      ...(normalized.input === undefined ? {} : { input: normalized.input }),
    });
  }

  private updateTool(update: AcpUpdate): void {
    const toolCallId = typeof update['toolCallId'] === 'string' ? update['toolCallId'] : undefined;
    if (toolCallId === undefined) return;
    const open = this.openTools.get(toolCallId);
    const status = this.statusOf(update['status'] ?? open?.status);
    const rawTitle = typeof update['title'] === 'string' ? update['title'] : undefined;
    const rawKind = typeof update['kind'] === 'string' ? update['kind'] : open?.kind;
    const rawInput = update['rawInput'] ?? update['input'];

    if (open === undefined) {
      this.startTool({ ...update, status });
      return;
    }

    const normalized =
      rawTitle !== undefined || rawInput !== undefined
        ? normalizeAcpToolCall(rawTitle ?? open.title, rawKind, rawInput ?? open.input)
        : undefined;
    const nextTitle = rawTitle !== undefined ? (normalized?.title ?? rawTitle) : undefined;
    const nextTarget = normalized?.target ?? open.target;
    const nextInput =
      normalized?.input !== undefined ? { ...open.input, ...normalized.input } : open.input;

    if (!TERMINAL_TOOL_STATUS.has(status)) {
      this.openTools.set(toolCallId, {
        ...open,
        name: open.name,
        kind: open.kind,
        ...(nextTitle === undefined ? {} : { title: nextTitle }),
        ...(nextTarget === undefined ? {} : { target: nextTarget }),
        ...(nextInput === undefined ? {} : { input: nextInput }),
        status,
      });
      this.log.push({
        type: 'tool.update',
        toolCallId,
        status,
        ...(nextTitle === undefined ? {} : { title: nextTitle }),
        ...(nextTarget === undefined ? {} : { target: nextTarget }),
        ...(rawInput === undefined && normalized?.input === undefined ? {} : { input: nextInput }),
      });
      return;
    }

    if ((rawInput !== undefined || nextTitle !== undefined) && (nextTarget !== open.target || rawInput !== undefined)) {
      this.log.push({
        type: 'tool.update',
        toolCallId,
        ...(nextTitle === undefined ? {} : { title: nextTitle }),
        ...(nextTarget === undefined ? {} : { target: nextTarget }),
        ...(nextInput === undefined ? {} : { input: nextInput }),
      });
    }

    const result = textOfContent(update['content']) || textOfContent(update['rawOutput']);
    this.openTools.delete(toolCallId);
    this.log.push({
      type: 'tool.end',
      toolCallId,
      status: status === 'failed' ? 'failed' : 'completed',
      durationMs: Date.now() - open.startedAt,
      ...(result === '' ? {} : { result }),
      ...(status === 'failed' ? { isError: true, errorMessage: result.slice(0, 400) } : {}),
    });
  }

  private statusOf(value: unknown): ToolStatus {
    switch (value) {
      case 'completed':
        return 'completed';
      case 'failed':
        return 'failed';
      case 'in_progress':
        return 'in_progress';
      default:
        return 'pending';
    }
  }

  private onRequest(id: number | string, method: string, params: unknown): void {
    if (method !== 'session/request_permission') {
      this.peer?.respondError(id, -32601, `unsupported client method ${method}`);
      return;
    }
    const frame = params as
      | {
          toolCall?: { toolCallId?: string; title?: string; kind?: string; rawInput?: unknown };
          options?: readonly { optionId?: string; name?: string; kind?: string }[];
        }
      | null;
    const toolCall = frame?.toolCall;
    const toolCallId = toolCall?.toolCallId ?? `perm-${String(id)}`;
    const options: PermissionOption[] = (frame?.options ?? [])
      .filter((option): option is { optionId: string; name?: string; kind?: string } => typeof option.optionId === 'string')
      .map((option) => ({
        optionId: option.optionId,
        label: option.name ?? option.optionId,
        kind: option.kind === 'allow_always'
          ? 'allow_always'
          : option.kind === 'reject_once' || option.kind === 'reject_always'
            ? 'reject_once'
            : 'allow_once',
      }));

    const normalized = normalizeAcpToolCall(toolCall?.title, toolCall?.kind, toolCall?.rawInput);
    if (!this.log.hasAnnounced(toolCallId)) {
      this.startTool({
        toolCallId,
        title: toolCall?.title,
        kind: toolCall?.kind,
        status: 'pending',
        rawInput: toolCall?.rawInput,
      });
    }

    if (shouldAutoApproveAcpPermission(this.mode, normalized, this.cwd)) {
      const preferAlways =
        normalized.studioLeaf !== undefined ||
        normalized.kind === 'read' ||
        normalized.kind === 'search' ||
        normalized.kind === 'think';
      const allowOption = preferAlways
        ? (options.find((opt) => opt.kind === 'allow_always') ?? options.find((opt) => opt.kind === 'allow_once'))
        : (options.find((opt) => opt.kind === 'allow_once') ?? options.find((opt) => opt.kind === 'allow_always'));
      if (allowOption !== undefined) {
        this.peer?.respond(id, { outcome: { outcome: 'selected', optionId: allowOption.optionId } });
        return;
      }
    }

    const requestId = String(id);
    this.permissions.set(requestId, {
      rpcId: id,
      toolCallId,
      toolName: normalized.name,
      options,
    });
    const command = commandOf(normalized);
    const destructiveClass =
      normalized.kind === 'execute' && command !== '' ? classifyDestructiveGit(command) : undefined;
    const deletePaths =
      normalized.studioLeaf === 'delete_project_file' ? deleteProjectFilePaths(normalized.input).paths : undefined;

    this.log.parkQuestion(Date.now());
    this.log.push({
      type: 'permission.requested',
      requestId,
      toolCallId,
      toolName: normalized.name,
      title: normalized.title,
      ...((normalized.kind === 'read' || normalized.kind === 'edit' || normalized.kind === 'delete') &&
      normalized.target !== undefined
        ? { blockedPath: normalized.target }
        : {}),
      ...(deletePaths === undefined ? {} : { deletePaths }),
      ...(destructiveClass === undefined ? {} : { destructiveClass }),
      ...(normalized.input !== undefined
        ? { input: normalized.input }
        : toolCall?.rawInput !== undefined
          ? { input: toolCall.rawInput }
          : {}),
      options,
    });
    this.publishState();
  }

  prompt(
    text: string,
    attachments: PromptAttachment[] = [],
    context?: string,
    origin: PromptOrigin = 'user',
    display?: { origin: PromptOrigin; hidden?: true },
  ): boolean {
    if (this.closed || this.sessionId === undefined || this.log.isTurnLive) return false;

    const turnId = this.log.beginTurn(origin);
    this.lastTurn = { id: turnId };
    this.turnCostUsd = undefined;
    this.log.push({
      type: 'message.user',
      turnId,
      text,
      origin: display?.origin ?? origin,
      ...(display?.hidden === true ? { hidden: true as const } : {}),
      ...(context === undefined ? {} : { context }),
    });
    this.streaming = true;
    this.publishState();

    void this.peer
      ?.request('session/prompt', { sessionId: this.sessionId, prompt: this.promptBlocks(text, attachments, context) }, 0)
      .then((result) => {
        if (this.closed) return;
        const response = result as { stopReason?: string; usage?: unknown } | null;
        this.finishTurn(response?.stopReason ?? 'end_turn', response?.usage);
      })
      .catch((error: unknown) => {
        if (this.closed) return;
        const message = error instanceof Error ? error.message : String(error);
        this.log.push({ type: 'session.error', message, code: 'unknown' });
        this.finishTurn('refusal');
      });
    return true;
  }

  private promptBlocks(text: string, attachments: readonly PromptAttachment[], context?: string): { type: string; text?: string; mimeType?: string; data?: string }[] {
    const { images, files, elements, skills } = splitAttachments(attachments);
    const resolved = resolveAttachments([...images, ...files], (id) => readProjectAttachment(this.cwd, id));
    const unreadable = resolved.filter((attachment) => attachment.mediaType === 'application/pdf');
    const sendable = resolved.filter((attachment) => attachment.mediaType !== 'application/pdf');
    const lead = [
      text,
      context ?? '',
      formatArtifactAttachments(attachments),
      unreadable.length === 0
        ? ''
        : `The user attached ${unreadable.map((attachment) => attachment.name ?? 'a PDF').join(', ')}, which this agent cannot read inline. Ask them to save it into the project first.`,
    ]
      .filter((part) => part !== '')
      .join('\n\n');
    const content = buildPromptContent(lead, sendable, elements, skills);
    if (typeof content === 'string') return content === '' ? [] : [{ type: 'text', text: content }];
    return content.map((block) =>
      block.type === 'image'
        ? { type: 'image', mimeType: block.source.media_type, data: block.source.data }
        : { type: 'text', text: block.type === 'text' ? block.text : '' },
    );
  }

  private finishTurn(stopReason: string, usage?: unknown): void {
    this.closeBlocks();
    for (const [toolCallId, open] of this.openTools) {
      this.log.push({ type: 'tool.end', toolCallId, status: 'canceled', errorMessage: 'the turn ended' });
      open.status = 'canceled';
    }
    this.openTools.clear();
    const tally = this.log.turnTally();
    this.streaming = false;
    if (this.lastTurn !== undefined && tally !== undefined) {
      const tokens = tokensFrom(usage, this.contextWindow);
      this.log.push({
        type: 'turn.ended',
        turnId: this.lastTurn.id,
        stopReason,
        ...(tally.durationMs === undefined ? {} : { durationMs: tally.durationMs }),
        ...(tokens === undefined ? {} : { tokens }),
        ...(this.turnCostUsd === undefined ? {} : { totalCostUsd: this.turnCostUsd }),
        ...(tally.filesChanged === 0 ? {} : { filesChanged: tally.filesChanged }),
        ...(tally.waitedMs === 0 ? {} : { waitedMs: tally.waitedMs }),
      });
      this.opts.onTurnEnded?.({ ...tally, stopReason });
    }
    this.publishState();
  }

  private endTurn(reason: 'completed' | 'error' | 'interrupted' | 'max_turns', message: string): void {
    if (!this.log.isTurnLive) return;
    this.log.push({ type: 'session.error', message });
    this.closeBlocks();
    for (const toolCallId of this.openTools.keys()) {
      this.log.push({ type: 'tool.end', toolCallId, status: 'canceled', errorMessage: message });
    }
    this.openTools.clear();
    this.log.turnTally();
    this.streaming = false;
    this.log.push({ type: 'turn.ended', turnId: this.lastTurn?.id ?? this.log.turnId, stopReason: reason });
    this.publishState();
  }

  private async selectModel(model: string): Promise<boolean> {
    if (this.sessionId === undefined || this.peer === undefined) return false;
    try {
      await this.peer.request('session/set_config_option', { sessionId: this.sessionId, configId: 'model', value: model }, 20_000);
      return true;
    } catch {
      try {
        await this.peer.request('session/set_model', { sessionId: this.sessionId, modelId: model }, 20_000);
        return true;
      } catch {
        return false;
      }
    }
  }

  async setModel(model: string): Promise<ModelPick> {
    const accepted = await this.selectModel(model);
    if (!accepted) return { accepted: false };
    this.model = model;
    this.log.push({ type: 'session.settings', modelSelection: { kind: 'picked', model } });
    return { accepted: true };
  }

  private async selectEffort(effort: EffortLevel): Promise<boolean> {
    if (this.sessionId === undefined || this.peer === undefined) return false;
    try {
      await this.peer.request(
        'session/set_config_option',
        { sessionId: this.sessionId, configId: 'thought_level', value: effort },
        15_000,
      );
      return true;
    } catch {
      return false;
    }
  }

  async setEffort(effort: EffortLevel | null): Promise<void> {
    const next: EffortLevel = effort ?? 'high';
    if (await this.selectEffort(next)) {
      this.effort = next;
      this.log.push({ type: 'session.settings', effort: next });
    }
  }

  private async selectMode(mode: PermissionMode): Promise<boolean> {
    if (this.sessionId === undefined || this.peer === undefined) return false;
    const candidates = mode === 'auto' ? ['auto', 'accept-edits'] : [agyModeFor(mode)];
    for (const modeId of candidates) {
      try {
        await this.peer.request('session/set_config_option', { sessionId: this.sessionId, configId: 'mode', value: modeId }, 15_000);
        return true;
      } catch {
        try {
          await this.peer.request('session/set_mode', { sessionId: this.sessionId, modeId }, 15_000);
          return true;
        } catch {
          // Try next compatible mode ID (e.g. accept-edits on older agy builds).
        }
      }
    }
    return false;
  }

  async setPermissionMode(mode: PermissionMode): Promise<boolean> {
    if (!OFFERED_PERMISSION_MODES.includes(mode)) return false;
    if (!(await this.selectMode(mode))) return false;
    this.mode = mode;
    this.log.push({ type: 'session.settings', permissionMode: mode });
    return true;
  }

  respond(requestId: string, optionId: string): boolean {
    const pending = this.permissions.get(requestId);
    if (pending === undefined || this.peer === undefined) return false;
    this.permissions.delete(requestId);
    this.peer.respond(pending.rpcId, { outcome: { outcome: 'selected', optionId } });
    const chosen = pending.options.find((option) => option.optionId === optionId);
    this.log.unparkQuestion();
    this.log.push({
      type: 'permission.resolved',
      requestId,
      toolCallId: pending.toolCallId,
      optionId,
      outcome: chosen?.kind === 'allow_always' ? 'allow_always' : chosen?.kind === 'reject_once' ? 'deny' : 'allow_once',
    });
    this.publishState();
    return true;
  }

  answerQuestion(_text: string, _attachments?: PromptAttachment[], _context?: string): boolean {
    return false;
  }

  async dismissQuestion(): Promise<boolean> {
    const [first] = this.permissions.entries();
    if (first === undefined || this.peer === undefined) return false;
    const [requestId, pending] = first;
    this.permissions.delete(requestId);
    this.peer.respond(pending.rpcId, { outcome: { outcome: 'cancelled' } });
    this.log.unparkQuestion();
    this.log.push({
      type: 'permission.resolved',
      requestId,
      toolCallId: pending.toolCallId,
      outcome: 'canceled',
      dismissed: true,
    });
    this.publishState();
    return true;
  }

  async interrupt(): Promise<void> {
    if (this.sessionId === undefined || this.peer === undefined) return;
    this.peer.notify('session/cancel', { sessionId: this.sessionId });
    const stopped = this.lastTurn;
    const deadline = setTimeout(() => {
      if (this.lastTurn !== stopped || !this.log.isTurnLive) return;
      this.endTurn('interrupted', 'the turn was stopped');
    }, 4_000);
    deadline.unref();
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const [requestId, pending] of this.permissions) {
      this.peer?.respond(pending.rpcId, { outcome: { outcome: 'cancelled' } });
      this.permissions.delete(requestId);
    }
    if (this.sessionId !== undefined && this.peer !== undefined && !this.peer.isClosed) {
      this.peer.notify('session/cancel', { sessionId: this.sessionId });
    }
    this.closeBlocks();
    for (const toolCallId of this.openTools.keys()) {
      this.log.push({ type: 'tool.end', toolCallId, status: 'canceled', errorMessage: 'Session ended' });
    }
    this.openTools.clear();
    if (this.log.isTurnLive) {
      const tally = this.log.turnTally();
      this.log.push({ type: 'turn.ended', turnId: this.lastTurn?.id ?? this.log.turnId, stopReason: 'interrupted' });
      if (tally !== undefined) this.opts.onTurnEnded?.({ ...tally, stopReason: 'interrupted' });
    }
    this.streaming = false;
    this.publishState();
    this.opts.onEnded?.({ reason: 'interrupted', durationMs: 0, turnCount: this.log.turnCount });
    await this.peer?.close();
  }
}
