import { describe, expect, test } from 'bun:test';
import {
  clearPreviewHealth,
  formatPreviewHealthForTool,
  getPreviewHealth,
  reportPreviewHealth,
} from './preview-health.js';

describe('preview-health registry', () => {
  test('stores desktop/mobile health, deduplicates errors, and caps at 10 unique entries', () => {
    const dir = '/test-home/seaotter-preview-health-a';
    clearPreviewHealth(dir);

    const rawErrors = [
      'TypeError: alpha',
      'TypeError: beta',
      'TypeError: alpha',
      ...Array.from({ length: 12 }, (_, i) => `Error #${String(i)}`),
    ];
    reportPreviewHealth({
      workspacePath: dir,
      viewport: 'desktop',
      status: 'runtime-error',
      url: 'http://localhost:5173/',
      errors: rawErrors,
      fingerprint: 'fp-desk-1',
    });

    const snap = getPreviewHealth(dir);
    expect(snap).not.toBeNull();
    expect(snap?.desktop?.errors.length).toBe(10);
    expect(snap?.desktop?.errors[0]).toBe('Error #2');
    expect(snap?.desktop?.errors[9]).toBe('Error #11');

    const payload = JSON.parse(formatPreviewHealthForTool(dir)) as {
      status: string;
      guidance: string;
      desktop: { errors: string[] } | null;
      mobile: null;
    };
    expect(payload.status).toBe('runtime-error');
    expect(payload.guidance).toContain('2 attempts');
    expect(payload.desktop?.errors.length).toBe(10);
    expect(payload.mobile).toBeNull();

    clearPreviewHealth(dir);
  });

  test('prioritizes offline status across viewports and resets cleanly on clear', () => {
    const dir = '/test-home/seaotter-preview-health-b';
    clearPreviewHealth(dir);

    reportPreviewHealth({
      workspacePath: dir,
      viewport: 'desktop',
      status: 'runtime-error',
      url: 'http://localhost:5173/',
      errors: ['HTTP 500 /api/items'],
      fingerprint: 'fp-err',
    });
    reportPreviewHealth({
      workspacePath: dir,
      viewport: 'mobile',
      status: 'offline',
      url: 'http://localhost:5173/',
      errorCode: -102,
      errorDescription: 'ERR_CONNECTION_REFUSED',
      errors: [],
      fingerprint: 'fp-off',
    });

    const offlinePayload = JSON.parse(formatPreviewHealthForTool(dir)) as { status: string };
    expect(offlinePayload.status).toBe('offline');

    clearPreviewHealth(dir);
    expect(getPreviewHealth(dir)).toBeNull();
    const emptyPayload = JSON.parse(formatPreviewHealthForTool(dir)) as { status: string };
    expect(emptyPayload.status).toBe('healthy');
  });
});
