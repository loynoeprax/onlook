export interface ParsedDeployLogLine {
  index: number;
  text: string;
  severity: 'normal' | 'warning' | 'error';
}

const ANSI_PATTERN = /\x1b\[[0-9;?]*[A-Za-z]/g;
const PRIMARY_ERROR_PATTERN =
  /##\[error\]|\b(?:Error:|ERR!|FATAL:|Process completed with exit code [1-9])/i;
const SECONDARY_ERROR_PATTERN =
  /^\s*✗\s+|\b(?:UnhandledPromiseRejection|AssertionError|TypeError:|SyntaxError:|ReferenceError:)\b/;
const WARNING_PATTERN = /##\[warning\]/i;

export function stripAnsi(input: string): string {
  return input.replace(ANSI_PATTERN, '');
}

export function parseDeployLogLines(raw: string): ParsedDeployLogLine[] {
  if (!raw) return [];
  const cleaned = stripAnsi(raw);
  const rows = cleaned.split(/\r?\n/);
  return rows.map((text, index) => {
    let severity: ParsedDeployLogLine['severity'] = 'normal';
    if (PRIMARY_ERROR_PATTERN.test(text) || SECONDARY_ERROR_PATTERN.test(text)) {
      severity = 'error';
    } else if (WARNING_PATTERN.test(text)) {
      severity = 'warning';
    }
    return { index, text, severity };
  });
}

export function findFirstErrorLineIndex(lines: ParsedDeployLogLine[]): number {
  const primary = lines.findIndex((line) => PRIMARY_ERROR_PATTERN.test(line.text));
  if (primary >= 0) return primary;
  return lines.findIndex((line) => line.severity === 'error');
}

export function buildDeployErrorContext(raw: string, maxChars = 3000): string {
  const lines = parseDeployLogLines(raw);
  const firstIdx = findFirstErrorLineIndex(lines);
  if (firstIdx < 0) {
    return stripAnsi(raw).slice(-maxChars);
  }

  const start = Math.max(0, firstIdx - 12);
  const end = Math.min(lines.length, firstIdx + 32);
  const snippet = lines.slice(start, end).map((line) => line.text);

  const extraErrors = lines
    .filter((line) => (line.index < start || line.index >= end) && /##\[error\]/i.test(line.text))
    .map((line) => line.text);

  if (extraErrors.length > 0) {
    snippet.push('', '--- Additional Errors ---', ...extraErrors);
  }

  const combined = snippet.join('\n').trim();
  if (combined.length <= maxChars) return combined;
  return combined.slice(0, maxChars).trimEnd() + '\n... [truncated]';
}
