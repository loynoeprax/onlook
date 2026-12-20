import { app } from 'electron';
import { IPC_EMIT, IPC_INVOKE } from '@studio/events';
import { switchAgentTaskSession } from '../agent-host/index.js';
import { handle } from '../ipc/bridge.js';
import { senderProject } from '../ipc/project-scope.js';
import { canonicalPath } from '../lib/canonical-path.js';
import { tabHost } from '../tabs/host.js';
import { views } from '../tabs/views.js';
import { knownProject } from '../workspace/store.js';
import {
  analyzeWorkspaceDiff,
  commitWorkspaceChanges,
  createGithubRepository,
  createTurnCheckpoint,
  getWorkspaceFileDiff,
  importCustomRepository,
  inspectRepository,
  revertTurnCheckpoint,
  runWorkspaceVerify,
  switchBranchInRepo,
  syncDevCommandToProjectSetup,
} from './git-ops.js';
import {
  getLivingSpec,
  saveLivingSpec,
} from './spec-store.js';
import { getPreviewHealth, reportPreviewHealth } from './preview-health.js';
import { setSpecChangeListener, stopAllSpecWatchers } from './spec-watcher.js';
import {
  checkGhCliStatus,
  createReleaseTag,
  createWorkspacePullRequest,
  inspectWorkspaceRelease,
  setDeployStreamListener,
  startDeployLogStream,
  stopAllDeployLogs,
  stopDeployLogStream,
} from './release-ops.js';
import {
  discoverWorkspaceTests,
  runWorkspaceTestStream,
  setTestStreamListener,
  stopAllTests,
  stopWorkspaceTest,
} from './test-runner.js';
import {
  getWorkbenchProfile,
  hasWorkbenchProfile,
  listCheckpoints,
  saveWorkbenchProfile,
} from './store.js';

function assertWorkbenchAccess(senderId: number, workspacePath: string): string {
  if (typeof workspacePath !== 'string' || workspacePath.trim() === '' || workspacePath.includes('\0')) {
    throw new Error('Invalid workspace path.');
  }
  const canonical = canonicalPath(workspacePath);
  const viewProject = senderProject(senderId);
  if (viewProject !== undefined && viewProject.root !== canonical) {
    throw new Error('Access denied: sending tab is bound to a different project workspace.');
  }
  if (knownProject(canonical) === undefined && !hasWorkbenchProfile(canonical)) {
    throw new Error('Access denied: unknown project workspace.');
  }
  return canonical;
}

export function registerWorkbenchHandlers(): void {
  setSpecChangeListener((event) => {
    views.routeTo(event.workspacePath, IPC_EMIT.workbenchSpecChanged, event);
  });
  setTestStreamListener((event) => {
    views.routeTo(event.workspacePath, IPC_EMIT.workbenchTestStream, event);
  });
  setDeployStreamListener((event) => {
    views.routeTo(event.workspacePath, IPC_EMIT.workbenchDeployStream, event);
  });
  app.once('will-quit', () => {
    stopAllSpecWatchers();
    stopAllTests();
    stopAllDeployLogs();
  });

  handle(IPC_INVOKE.workbenchGetProfile, (event, request) => {
    const workspacePath = assertWorkbenchAccess(event.sender.id, request.workspacePath);
    const profile = getWorkbenchProfile(workspacePath);
    if (profile.devCommand.trim()) {
      syncDevCommandToProjectSetup(workspacePath, profile.devCommand, false);
    }
    return profile;
  });
  handle(IPC_INVOKE.workbenchSaveProfile, (event, profile) => {
    const workspacePath = assertWorkbenchAccess(event.sender.id, profile.workspacePath);
    const prev = getWorkbenchProfile(workspacePath);
    const saved = saveWorkbenchProfile({ ...profile, workspacePath });
    if (saved.devCommand.trim()) {
      syncDevCommandToProjectSetup(
        saved.workspacePath,
        saved.devCommand,
        prev.devCommand.trim() !== saved.devCommand.trim(),
      );
    }
    if (prev.activeTaskId !== saved.activeTaskId) {
      void switchAgentTaskSession(saved.workspacePath);
    }
    return saved;
  });
  handle(IPC_INVOKE.workbenchInspectRepo, (_event, request) =>
    inspectRepository(request.pathOrUrl),
  );
  handle(IPC_INVOKE.workbenchImportRepo, (_event, request) =>
    importCustomRepository(request),
  );
  handle(IPC_INVOKE.workbenchSwitchBranch, (event, request) => {
    const workspacePath = assertWorkbenchAccess(event.sender.id, request.workspacePath);
    return switchBranchInRepo({ ...request, workspacePath });
  });
  handle(IPC_INVOKE.workbenchCreateCheckpoint, (event, request) => {
    const workspacePath = assertWorkbenchAccess(event.sender.id, request.workspacePath);
    return createTurnCheckpoint(workspacePath, request.label);
  });
  handle(IPC_INVOKE.workbenchListCheckpoints, (event, request) => {
    const workspacePath = assertWorkbenchAccess(event.sender.id, request.workspacePath);
    return listCheckpoints(workspacePath);
  });
  handle(IPC_INVOKE.workbenchRevertCheckpoint, (event, request) => {
    const workspacePath = assertWorkbenchAccess(event.sender.id, request.workspacePath);
    return revertTurnCheckpoint({ ...request, workspacePath });
  });
  handle(IPC_INVOKE.workbenchAnalyzeDiff, (event, request) => {
    const workspacePath = assertWorkbenchAccess(event.sender.id, request.workspacePath);
    return analyzeWorkspaceDiff(workspacePath);
  });
  handle(IPC_INVOKE.workbenchRunVerify, (event, request) => {
    const workspacePath = assertWorkbenchAccess(event.sender.id, request.workspacePath);
    return runWorkspaceVerify({ ...request, workspacePath });
  });
  handle(IPC_INVOKE.workbenchCommit, (event, request) => {
    const workspacePath = assertWorkbenchAccess(event.sender.id, request.workspacePath);
    return commitWorkspaceChanges({ ...request, workspacePath });
  });
  handle(IPC_INVOKE.workbenchGetSpec, (event, request) => {
    const workspacePath = assertWorkbenchAccess(event.sender.id, request.workspacePath);
    return getLivingSpec({ ...request, workspacePath });
  });
  handle(IPC_INVOKE.workbenchSaveSpec, (event, request) => {
    const workspacePath = assertWorkbenchAccess(event.sender.id, request.workspacePath);
    return saveLivingSpec(workspacePath, request.spec);
  });
  handle(IPC_INVOKE.workbenchCreateGithubRepo, (_event, request) =>
    createGithubRepository(request, {
      revealWorkspace: (cwd) => {
        tabHost()?.revealWorkspace(cwd);
      },
    }),
  );
  handle(IPC_INVOKE.workbenchDiscoverTests, (event, request) => {
    const workspacePath = assertWorkbenchAccess(event.sender.id, request.workspacePath);
    return discoverWorkspaceTests(workspacePath);
  });
  handle(IPC_INVOKE.workbenchRunTest, (event, request) => {
    const workspacePath = assertWorkbenchAccess(event.sender.id, request.workspacePath);
    return runWorkspaceTestStream({ ...request, workspacePath });
  });
  handle(IPC_INVOKE.workbenchStopTest, (event, request) => {
    const workspacePath = assertWorkbenchAccess(event.sender.id, request.workspacePath);
    return stopWorkspaceTest(workspacePath);
  });
  handle(IPC_INVOKE.workbenchInspectRelease, (event, request) => {
    const workspacePath = assertWorkbenchAccess(event.sender.id, request.workspacePath);
    return inspectWorkspaceRelease(workspacePath);
  });
  handle(IPC_INVOKE.workbenchCreateTag, (event, request) => {
    const workspacePath = assertWorkbenchAccess(event.sender.id, request.workspacePath);
    return createReleaseTag({ ...request, workspacePath });
  });
  handle(IPC_INVOKE.workbenchStartDeployLog, (event, request) => {
    const workspacePath = assertWorkbenchAccess(event.sender.id, request.workspacePath);
    return startDeployLogStream({ ...request, workspacePath });
  });
  handle(IPC_INVOKE.workbenchStopDeployLog, (event, request) => {
    const workspacePath = assertWorkbenchAccess(event.sender.id, request.workspacePath);
    return stopDeployLogStream(workspacePath);
  });
  handle(IPC_INVOKE.workbenchCheckGh, () => checkGhCliStatus());
  handle(IPC_INVOKE.workbenchFileDiff, (event, request) => {
    const workspacePath = assertWorkbenchAccess(event.sender.id, request.workspacePath);
    return getWorkspaceFileDiff({ ...request, workspacePath });
  });
  handle(IPC_INVOKE.workbenchCreatePr, (event, request) => {
    const workspacePath = assertWorkbenchAccess(event.sender.id, request.workspacePath);
    return createWorkspacePullRequest({ ...request, workspacePath });
  });
  handle(IPC_INVOKE.workbenchReportPreviewHealth, (event, request) => {
    const workspacePath = assertWorkbenchAccess(event.sender.id, request.workspacePath);
    reportPreviewHealth({ ...request, workspacePath });
    return { ok: true as const };
  });
  handle(IPC_INVOKE.workbenchGetPreviewHealth, (event, request) => {
    const workspacePath = assertWorkbenchAccess(event.sender.id, request.workspacePath);
    return getPreviewHealth(workspacePath);
  });
}
