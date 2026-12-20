import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type {
  DesignWritePolicy,
  ProjectWorkbenchProfile,
  TurnCheckpoint,
  WorkbenchTask,
} from '@studio/events';
import { canonicalPath } from '../lib/canonical-path.js';
import { defineDomain } from '../state/store.js';

interface WorkbenchStateDoc {
  profiles: Record<string, ProjectWorkbenchProfile>;
  checkpoints: Record<string, TurnCheckpoint[]>;
}

const MAX_CHECKPOINTS_PER_PROJECT = 30;

const domain = defineDomain<WorkbenchStateDoc>({
  name: 'workbench',
  version: 1,
  fallback: () => ({ profiles: {}, checkpoints: {} }),
});

function readDoc(): WorkbenchStateDoc {
  const raw = domain.read();
  return {
    profiles: raw?.profiles ?? {},
    checkpoints: raw?.checkpoints ?? {},
  };
}

function readByWorkspacePath<T>(records: Record<string, T>, workspacePath: string): T | undefined {
  const canonical = canonicalPath(workspacePath);
  if (Object.hasOwn(records, canonical)) return records[canonical];
  if (Object.hasOwn(records, workspacePath)) return records[workspacePath];
  const resolved = resolve(workspacePath);
  if (Object.hasOwn(records, resolved)) return records[resolved];
  return undefined;
}

function writeByWorkspacePath<T>(records: Record<string, T>, rawPath: string, canonical: string, value: T): Record<string, T> {
  const next = { ...records };
  if (rawPath !== canonical && Object.hasOwn(next, rawPath)) {
    delete next[rawPath];
  }
  const resolved = resolve(rawPath);
  if (resolved !== canonical && Object.hasOwn(next, resolved)) {
    delete next[resolved];
  }
  next[canonical] = value;
  return next;
}

function detectDefaultDesignSpec(workspacePath: string): string {
  const localSpec = join(workspacePath, 'DESIGN.md');
  if (existsSync(localSpec)) return localSpec;
  const stitchSpec = join(workspacePath, '.stitch', 'DESIGN.md');
  if (existsSync(stitchSpec)) return stitchSpec;
  return '';
}

function normalizeTaskId(id: string): string {
  const cleaned = id.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned || `task-${randomUUID().slice(0, 8)}`;
}

function normalizeProfile(profile: ProjectWorkbenchProfile): ProjectWorkbenchProfile {
  const now = profile.updatedAt || new Date().toISOString();
  const existingTasks = Array.isArray(profile.tasks) && profile.tasks.length > 0
    ? profile.tasks.map((task) => ({ ...task, id: normalizeTaskId(task.id) }))
    : [
        {
          id: 'task-default',
          title: 'Main Task',
          stage: profile.stage ?? 'design',
          requirementSummary: profile.requirementSummary ?? '',
          acceptanceCriteria: profile.acceptanceCriteria ?? [],
          updatedAt: now,
        } satisfies WorkbenchTask,
      ];
  const activeTask = existingTasks.find((task) => task.id === profile.activeTaskId) ?? existingTasks[0]!;
  return {
    ...profile,
    activeTaskId: activeTask.id,
    tasks: existingTasks,
    stage: activeTask.stage,
    requirementSummary: activeTask.requirementSummary,
    acceptanceCriteria: activeTask.acceptanceCriteria,
    updatedAt: now,
  };
}

function detectDefaultVerifyCommand(workspacePath: string): string {
  if (existsSync(join(workspacePath, 'package.json'))) return 'pnpm tsc --noEmit';
  if (existsSync(join(workspacePath, 'server.mjs'))) return 'node --check server.mjs';
  if (existsSync(join(workspacePath, 'index.mjs'))) return 'node --check index.mjs';
  if (existsSync(join(workspacePath, 'index.js'))) return 'node --check index.js';
  return '';
}

export function defaultProfileFor(
  workspacePath: string,
  overrides: Partial<ProjectWorkbenchProfile> = {},
): ProjectWorkbenchProfile {
  const canonical = canonicalPath(workspacePath);
  const isGit = existsSync(join(canonical, '.git'));
  const defaultPolicy: DesignWritePolicy = isGit ? 'sandbox' : 'free';
  const now = new Date().toISOString();
  const base: ProjectWorkbenchProfile = {
    workspacePath: canonical,
    stage: 'design',
    designWritePolicy: defaultPolicy,
    designSpecPath: detectDefaultDesignSpec(canonical),
    devCommand: '',
    verifyCommand: detectDefaultVerifyCommand(canonical),
    deployCommand: '',
    requirementSummary: '',
    acceptanceCriteria: [],
    updatedAt: now,
    ...overrides,
  };
  return normalizeProfile({ ...base, workspacePath: canonicalPath(base.workspacePath) });
}

export function hasWorkbenchProfile(workspacePath: string): boolean {
  const doc = readDoc();
  return readByWorkspacePath(doc.profiles, workspacePath) !== undefined;
}

export function activeTaskScopeFor(workspacePath: string): string | undefined {
  const doc = readDoc();
  const existing = readByWorkspacePath(doc.profiles, workspacePath);
  if (existing === undefined) return undefined;
  const normalized = normalizeProfile(existing);
  const taskId = normalized.activeTaskId;
  return taskId && taskId !== 'task-default' ? taskId : undefined;
}

export function findWorkbenchProfile(workspacePath: string): ProjectWorkbenchProfile | undefined {
  const doc = readDoc();
  const canonical = canonicalPath(workspacePath);
  const existing = readByWorkspacePath(doc.profiles, workspacePath);
  return existing !== undefined ? normalizeProfile({ ...existing, workspacePath: canonical }) : undefined;
}

export function getWorkbenchProfile(workspacePath: string): ProjectWorkbenchProfile {
  return findWorkbenchProfile(workspacePath) ?? defaultProfileFor(canonicalPath(workspacePath));
}

export function saveWorkbenchProfile(profile: ProjectWorkbenchProfile): ProjectWorkbenchProfile {
  const doc = readDoc();
  const canonical = canonicalPath(profile.workspacePath);
  const next: ProjectWorkbenchProfile = normalizeProfile({
    ...profile,
    workspacePath: canonical,
    updatedAt: new Date().toISOString(),
  });
  domain.write({
    ...doc,
    profiles: writeByWorkspacePath(doc.profiles, profile.workspacePath, canonical, next),
  });
  return next;
}

export function listCheckpoints(workspacePath: string): TurnCheckpoint[] {
  const doc = readDoc();
  return readByWorkspacePath(doc.checkpoints, workspacePath) ?? [];
}

export function pushCheckpoint(checkpoint: TurnCheckpoint): TurnCheckpoint[] {
  const doc = readDoc();
  const canonical = canonicalPath(checkpoint.workspacePath);
  const normalizedCheckpoint: TurnCheckpoint = { ...checkpoint, workspacePath: canonical };
  const existing = readByWorkspacePath(doc.checkpoints, checkpoint.workspacePath) ?? [];
  const next = [normalizedCheckpoint, ...existing].slice(0, MAX_CHECKPOINTS_PER_PROJECT);
  domain.write({
    ...doc,
    checkpoints: writeByWorkspacePath(doc.checkpoints, checkpoint.workspacePath, canonical, next),
  });
  return next;
}

export function updateCheckpointTurnId(workspacePath: string, checkpointId: string, turnId: string): boolean {
  const doc = readDoc();
  const canonical = canonicalPath(workspacePath);
  const existing = readByWorkspacePath(doc.checkpoints, workspacePath);
  if (!existing) return false;
  let updated = false;
  const next = existing.map((item) => {
    if (item.id !== checkpointId) return item;
    updated = true;
    return { ...item, turnId };
  });
  if (!updated) return false;
  domain.write({
    ...doc,
    checkpoints: writeByWorkspacePath(doc.checkpoints, workspacePath, canonical, next),
  });
  return true;
}

export function findCheckpoint(workspacePath: string, checkpointId: string): TurnCheckpoint | undefined {
  return listCheckpoints(workspacePath).find((item) => item.id === checkpointId);
}
