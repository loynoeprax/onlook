import { app } from 'electron';
import { IPC_EMIT, IPC_INVOKE } from '@studio/events';
import { switchAgentTaskSession } from '../agent-host/index.js';
import { handle } from '../ipc/bridge.js';
import { broadcastToRenderers } from '../tabs/broadcast.js';
import { tabHost } from '../tabs/host.js';
import {
  analyzeWorkspaceDiff,
  commitWorkspaceChanges,
  createGithubRepository,
  createTurnCheckpoint,
  importCustomRepository,
  inspectRepository,
  revertTurnCheckpoint,
  runWorkspaceVerify,
  switchBranchInRepo,
} from './git-ops.js';
import {
  getLivingSpec,
  saveLivingSpec,
} from './spec-store.js';
import { setSpecChangeListener, stopAllSpecWatchers } from './spec-watcher.js';
import {
  createReleaseTag,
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
  listCheckpoints,
  saveWorkbenchProfile,
} from './store.js';

export function registerWorkbenchHandlers(): void {
  setSpecChangeListener((event) => {
    broadcastToRenderers(IPC_EMIT.workbenchSpecChanged, event);
  });
  setTestStreamListener((event) => {
    broadcastToRenderers(IPC_EMIT.workbenchTestStream, event);
  });
  setDeployStreamListener((event) => {
    broadcastToRenderers(IPC_EMIT.workbenchDeployStream, event);
  });
  app.once('will-quit', () => {
    stopAllSpecWatchers();
    stopAllTests();
    stopAllDeployLogs();
  });

  handle(IPC_INVOKE.workbenchGetProfile, (_event, request) =>
    getWorkbenchProfile(request.workspacePath),
  );
  handle(IPC_INVOKE.workbenchSaveProfile, (_event, profile) => {
    const prev = getWorkbenchProfile(profile.workspacePath);
    const saved = saveWorkbenchProfile(profile);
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
  handle(IPC_INVOKE.workbenchSwitchBranch, (_event, request) =>
    switchBranchInRepo(request),
  );
  handle(IPC_INVOKE.workbenchCreateCheckpoint, (_event, request) =>
    createTurnCheckpoint(request.workspacePath, request.label),
  );
  handle(IPC_INVOKE.workbenchListCheckpoints, (_event, request) =>
    listCheckpoints(request.workspacePath),
  );
  handle(IPC_INVOKE.workbenchRevertCheckpoint, (_event, request) =>
    revertTurnCheckpoint(request),
  );
  handle(IPC_INVOKE.workbenchAnalyzeDiff, (_event, request) =>
    analyzeWorkspaceDiff(request.workspacePath),
  );
  handle(IPC_INVOKE.workbenchRunVerify, (_event, request) =>
    runWorkspaceVerify(request),
  );
  handle(IPC_INVOKE.workbenchCommit, (_event, request) =>
    commitWorkspaceChanges(request),
  );
  handle(IPC_INVOKE.workbenchGetSpec, (_event, request) =>
    getLivingSpec(request),
  );
  handle(IPC_INVOKE.workbenchSaveSpec, (_event, request) =>
    saveLivingSpec(request.workspacePath, request.spec),
  );
  handle(IPC_INVOKE.workbenchCreateGithubRepo, (_event, request) =>
    createGithubRepository(request, {
      revealWorkspace: (cwd) => {
        tabHost()?.revealWorkspace(cwd);
      },
    }),
  );
  handle(IPC_INVOKE.workbenchDiscoverTests, (_event, request) =>
    discoverWorkspaceTests(request.workspacePath),
  );
  handle(IPC_INVOKE.workbenchRunTest, (_event, request) =>
    runWorkspaceTestStream(request),
  );
  handle(IPC_INVOKE.workbenchStopTest, (_event, request) =>
    stopWorkspaceTest(request.workspacePath),
  );
  handle(IPC_INVOKE.workbenchInspectRelease, (_event, request) =>
    inspectWorkspaceRelease(request.workspacePath),
  );
  handle(IPC_INVOKE.workbenchCreateTag, (_event, request) =>
    createReleaseTag(request),
  );
  handle(IPC_INVOKE.workbenchStartDeployLog, (_event, request) =>
    startDeployLogStream(request),
  );
  handle(IPC_INVOKE.workbenchStopDeployLog, (_event, request) =>
    stopDeployLogStream(request.workspacePath),
  );
}
