import { describe, expect, it } from 'bun:test';
import {
  buildDeployErrorContext,
  findFirstErrorLineIndex,
  parseDeployLogLines,
  stripAnsi,
} from './releaseLogs.js';

describe('releaseLogs parsing & error triage', () => {
  it('strips ANSI sequences and classifies warning/error lines', () => {
    expect(stripAnsi('\x1b[36;1mmkdir -p _site\x1b[0m')).toBe('mkdir -p _site');

    const raw = [
      '  ✓ Checkout (success)',
      '  ✗ Configure Pages (failure)',
      '##[warning]Get Pages site failed.',
      '##[error]Create Pages site failed. Error: Resource not accessible by integration',
      'Cleaning up orphan processes',
      '##[warning]Node.js 20 is deprecated.',
    ].join('\n');

    const lines = parseDeployLogLines(raw);
    expect(lines[0]?.severity).toBe('normal');
    expect(lines[1]?.severity).toBe('error');
    expect(lines[2]?.severity).toBe('warning');
    expect(lines[3]?.severity).toBe('error');
    expect(findFirstErrorLineIndex(lines)).toBe(3);
  });

  it('centers AI error context around the primary failure instead of trailing cleanup lines', () => {
    const padding = Array.from({ length: 80 }, (_, idx) => `2026-12-20T00:00:00Z cleanup line ${idx}`);
    const raw = [
      '2026-12-20T00:00:00Z Run actions/configure-pages@v5',
      '2026-12-20T00:00:01Z ##[error]Create Pages site failed. Error: Resource not accessible by integration',
      '2026-12-20T00:00:02Z ##[error]Process completed with exit code 1.',
      ...padding,
    ].join('\n');

    const context = buildDeployErrorContext(raw, 400);
    expect(context).toContain('Create Pages site failed');
    expect(context).not.toContain('cleanup line 79');
  });
});
