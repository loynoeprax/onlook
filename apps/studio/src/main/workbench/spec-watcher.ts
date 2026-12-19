import { existsSync, readdirSync, watch, type FSWatcher } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SpecChangedEvent } from '@studio/events';

type SpecChangeListener = (event: SpecChangedEvent) => void;

interface WorkspaceWatchEntry {
  workspacePath: string;
  mode: 'specs' | 'onlook' | 'root';
  watchers: Map<string, FSWatcher>;
  timers: Map<string, ReturnType<typeof setTimeout>>;
  listener: SpecChangeListener;
}

const DEBOUNCE_MS = 160;
const entries = new Map<string, WorkspaceWatchEntry>();
let defaultListener: SpecChangeListener = () => {};

export function setSpecChangeListener(listener: SpecChangeListener): void {
  defaultListener = listener;
}

export function emitSpecChanged(event: SpecChangedEvent): void {
  defaultListener(event);
}

function closeWatchers(entry: WorkspaceWatchEntry): void {
  for (const watcher of entry.watchers.values()) {
    try {
      watcher.close();
    } catch {
      // Watcher already closed.
    }
  }
  entry.watchers.clear();
}

function clearTimers(entry: WorkspaceWatchEntry): void {
  for (const timer of entry.timers.values()) {
    clearTimeout(timer);
  }
  entry.timers.clear();
}

function scheduleEmit(entry: WorkspaceWatchEntry, taskId?: string): void {
  const key = taskId ?? '*';
  const prev = entry.timers.get(key);
  if (prev) clearTimeout(prev);
  const timer = setTimeout(() => {
    entry.timers.delete(key);
    entry.listener({
      workspacePath: entry.workspacePath,
      ...(taskId ? { taskId } : {}),
      updatedAt: new Date().toISOString(),
    });
  }, DEBOUNCE_MS);
  entry.timers.set(key, timer);
}

function isRelevantFilename(filename: string | null | undefined): boolean {
  if (!filename) return true;
  if (filename.endsWith('.tmp')) return false;
  return filename === 'spec.json' || filename.endsWith('.md');
}

function attachTaskSubdirWatchers(entry: WorkspaceWatchEntry, specsDir: string): void {
  if (!existsSync(specsDir)) return;
  let items: string[] = [];
  try {
    items = readdirSync(specsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch {
    return;
  }

  for (const taskId of items) {
    const taskDir = join(specsDir, taskId);
    if (entry.watchers.has(taskDir)) continue;
    try {
      const watcher = watch(taskDir, { persistent: false }, (_eventType, rawName) => {
        const name = rawName ? String(rawName) : undefined;
        if (!isRelevantFilename(name)) return;
        scheduleEmit(entry, taskId);
      });
      watcher.on('error', () => {
        try {
          watcher.close();
        } catch {
          // Ignore close failure.
        }
        entry.watchers.delete(taskDir);
      });
      entry.watchers.set(taskDir, watcher);
    } catch {
      // Directory may have vanished between readdir and watch.
    }
  }
}

function configureWatchers(entry: WorkspaceWatchEntry): void {
  closeWatchers(entry);
  const specsDir = join(entry.workspacePath, '.onlook', 'specs');
  const onlookDir = join(entry.workspacePath, '.onlook');

  if (existsSync(specsDir)) {
    entry.mode = 'specs';
    try {
      const specsWatcher = watch(specsDir, { persistent: false }, (_eventType, rawName) => {
        const name = rawName ? String(rawName) : undefined;
        if (name?.endsWith('.tmp')) return;
        attachTaskSubdirWatchers(entry, specsDir);
        scheduleEmit(entry, name && !name.includes('.') ? name : undefined);
      });
      specsWatcher.on('error', () => {
        configureWatchers(entry);
      });
      entry.watchers.set(specsDir, specsWatcher);
    } catch {
      return;
    }
    attachTaskSubdirWatchers(entry, specsDir);
    return;
  }

  if (existsSync(onlookDir)) {
    entry.mode = 'onlook';
    try {
      const onlookWatcher = watch(onlookDir, { persistent: false }, (_eventType, rawName) => {
        const name = rawName ? String(rawName) : undefined;
        if (name === 'specs' || existsSync(specsDir)) {
          configureWatchers(entry);
          scheduleEmit(entry);
        }
      });
      onlookWatcher.on('error', () => {
        configureWatchers(entry);
      });
      entry.watchers.set(onlookDir, onlookWatcher);
    } catch {
      return;
    }
    return;
  }

  if (!existsSync(entry.workspacePath)) return;
  entry.mode = 'root';
  try {
    const rootWatcher = watch(entry.workspacePath, { persistent: false }, (_eventType, rawName) => {
      const name = rawName ? String(rawName) : undefined;
      if (name === '.onlook' || existsSync(onlookDir)) {
        configureWatchers(entry);
        if (existsSync(specsDir)) scheduleEmit(entry);
      }
    });
    rootWatcher.on('error', () => {
      closeWatchers(entry);
    });
    entry.watchers.set(entry.workspacePath, rootWatcher);
  } catch {
    // Non-watchable path (e.g. deleted folder or unsupported filesystem).
  }
}

export function ensureSpecWatcher(workspacePath: string, onChange?: SpecChangeListener): void {
  const key = resolve(workspacePath);
  const existing = entries.get(key);
  if (existing) {
    if (onChange) existing.listener = onChange;
    if (existing.mode !== 'specs' && existsSync(join(key, '.onlook', 'specs'))) {
      configureWatchers(existing);
    }
    return;
  }

  const entry: WorkspaceWatchEntry = {
    workspacePath,
    mode: 'root',
    watchers: new Map(),
    timers: new Map(),
    listener: onChange ?? ((event) => defaultListener(event)),
  };
  entries.set(key, entry);
  configureWatchers(entry);
}

export function stopSpecWatcher(workspacePath: string): void {
  const key = resolve(workspacePath);
  const entry = entries.get(key);
  if (!entry) return;
  clearTimers(entry);
  closeWatchers(entry);
  entries.delete(key);
}

export function stopAllSpecWatchers(): void {
  for (const entry of entries.values()) {
    clearTimers(entry);
    closeWatchers(entry);
  }
  entries.clear();
}
