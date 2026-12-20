import type {
  PreviewHealthReport,
  PreviewHealthStatus,
  PreviewHealthUpdateRequest,
  PreviewViewportHealth,
} from '@studio/events';
import { canonicalPath } from '../lib/canonical-path.js';

const MAX_ERRORS_PER_VIEWPORT = 10;

const healthByWorkspace = new Map<string, PreviewHealthReport>();

function dedupeTailErrors(errors: readonly string[]): string[] {
  const seen = new Set<string>();
  const reversed: string[] = [];
  for (let i = errors.length - 1; i >= 0; i -= 1) {
    const trimmed = (errors[i] ?? '').trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    reversed.push(trimmed.slice(0, 500));
    if (reversed.length >= MAX_ERRORS_PER_VIEWPORT) break;
  }
  return reversed.reverse();
}

export function reportPreviewHealth(req: PreviewHealthUpdateRequest): PreviewHealthReport {
  const key = canonicalPath(req.workspacePath);
  const now = Date.now();
  const prev = healthByWorkspace.get(key);
  const viewportEntry: PreviewViewportHealth = {
    viewport: req.viewport,
    status: req.status,
    url: req.url,
    ...(req.errorCode !== undefined ? { errorCode: req.errorCode } : {}),
    ...(req.errorDescription !== undefined ? { errorDescription: req.errorDescription } : {}),
    errors: dedupeTailErrors(req.errors),
    fingerprint: req.fingerprint,
    updatedAt: now,
  };
  const next: PreviewHealthReport = {
    workspacePath: key,
    ...(prev?.desktop !== undefined ? { desktop: prev.desktop } : {}),
    ...(prev?.mobile !== undefined ? { mobile: prev.mobile } : {}),
    [req.viewport]: viewportEntry,
    updatedAt: now,
  };
  healthByWorkspace.set(key, next);
  return next;
}

export function getPreviewHealth(workspacePath: string): PreviewHealthReport | null {
  const key = canonicalPath(workspacePath);
  return healthByWorkspace.get(key) ?? null;
}

export function clearPreviewHealth(workspacePath: string): void {
  const key = canonicalPath(workspacePath);
  healthByWorkspace.delete(key);
}

function aggregatePreviewStatus(report: PreviewHealthReport | null): PreviewHealthStatus {
  if (!report) return 'healthy';
  const viewports = [report.desktop, report.mobile].filter(
    (entry): entry is PreviewViewportHealth => entry !== undefined,
  );
  if (viewports.some((entry) => entry.status === 'offline')) return 'offline';
  if (viewports.some((entry) => entry.status === 'runtime-error' || entry.errors.length > 0)) {
    return 'runtime-error';
  }
  return 'healthy';
}

export function formatPreviewHealthForTool(workspacePath: string): string {
  const report = getPreviewHealth(workspacePath);
  const status = aggregatePreviewStatus(report);
  const guidance =
    status === 'offline'
      ? 'Live Preview cannot reach the local dev server. Start or repair the dev server before finishing.'
      : status === 'runtime-error'
        ? 'Live Preview captured runtime errors. Diagnose and fix the root cause, then re-check with get_preview_errors. Stop auto-retrying after 2 attempts on the same error fingerprint and report findings to the user.'
        : report === null
          ? 'No Live Preview runtime health snapshot has been recorded yet for this workspace. Open Preview or run a dev server check if you need live verification.'
          : 'Live Preview reports no load failures or runtime console/network errors.';
  return JSON.stringify(
    {
      status,
      desktop: report?.desktop ?? null,
      mobile: report?.mobile ?? null,
      updatedAt: report?.updatedAt ?? null,
      guidance,
    },
    null,
    2,
  );
}
