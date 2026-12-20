import type { CreateGithubRepoRequest } from '@studio/events';

const COMMAND_PREFIX = /^\/(?:new-repo|create-repo|github-repo)\s+/i;

function tokenize(raw: string): string[] {
  const tokens: string[] = [];
  const regex = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(raw)) !== null) {
    tokens.push(match[1] ?? match[2] ?? match[3] ?? '');
  }
  return tokens;
}

export interface ChatCreateRepoDefaults {
  visibility?: 'public' | 'private';
  scaffold?: 'web-starter' | 'empty';
  parentDir?: string;
}

/**
 * Parses slash commands typed directly in Project Chat, e.g.:
 *   /new-repo cal-demo2 --private --desc "Calculator v2"
 *   /new-repo my-app --empty
 * Returns null for normal chat prompts so they continue to the AI agent.
 */
export function parseChatCreateRepoCommand(
  input: string,
  defaults?: ChatCreateRepoDefaults,
): CreateGithubRepoRequest | null {
  const trimmed = input.trim();
  if (!COMMAND_PREFIX.test(trimmed)) return null;
  const rest = trimmed.replace(COMMAND_PREFIX, '').trim();
  if (!rest) return null;

  const tokens = tokenize(rest);
  const name = tokens[0]?.trim();
  if (!name || name.startsWith('-')) return null;

  let visibility: 'public' | 'private' = defaults?.visibility ?? 'public';
  let scaffold: 'web-starter' | 'empty' = defaults?.scaffold ?? 'web-starter';
  let description = '';
  let parentDir = defaults?.parentDir ?? '';

  for (let i = 1; i < tokens.length; i += 1) {
    const token = tokens[i] ?? '';
    if (token === '--private') {
      visibility = 'private';
    } else if (token === '--public') {
      visibility = 'public';
    } else if (token === '--empty') {
      scaffold = 'empty';
    } else if (token === '--desc' || token === '--description') {
      const next = tokens[i + 1];
      if (next !== undefined) {
        description = next;
        i += 1;
      }
    } else if (token.startsWith('--desc=')) {
      description = token.slice('--desc='.length);
    } else if (token === '--dir' || token === '--parent-dir') {
      const next = tokens[i + 1];
      if (next !== undefined) {
        parentDir = next;
        i += 1;
      }
    } else if (!description && !token.startsWith('-')) {
      description = token;
    }
  }

  return {
    name,
    visibility,
    scaffold,
    ...(description.trim() ? { description: description.trim() } : {}),
    ...(parentDir.trim() ? { parentDir: parentDir.trim() } : {}),
    openInStudio: true,
  };
}
