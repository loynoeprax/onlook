export const WORKBENCH_STAGES = ['demand', 'design', 'develop', 'preview', 'test', 'release'] as const;

export type WorkbenchStage = (typeof WORKBENCH_STAGES)[number];

export type WorkbenchStageStatus = 'idle' | 'active' | 'passed' | 'warning';

export type DesignWritePolicy = 'sandbox' | 'targeted' | 'free';

export interface AcceptanceCriterion {
  id: string;
  text: string;
  target: 'both' | 'desktop' | 'mobile';
  status: 'pending' | 'passed' | 'failed';
  note?: string;
}

export interface WorkbenchTask {
  id: string;
  title: string;
  stage: WorkbenchStage;
  requirementSummary: string;
  acceptanceCriteria: AcceptanceCriterion[];
  updatedAt: string;
}

export interface ProjectWorkbenchProfile {
  workspacePath: string;
  stage: WorkbenchStage;
  activeTaskId?: string;
  tasks?: WorkbenchTask[];
  designWritePolicy: DesignWritePolicy;
  designSpecPath: string;
  devCommand: string;
  verifyCommand: string;
  deployCommand: string;
  requirementSummary: string;
  acceptanceCriteria: AcceptanceCriterion[];
  updatedAt: string;
}

export interface GitBranchInfo {
  current: string;
  local: string[];
  remote: string[];
  isDirty: boolean;
  changedCount: number;
  worktreeMode: 'in-place' | 'worktree';
}

export interface RepoInspectResultOk {
  ok: true;
  repoRoot: string;
  repoName: string;
  isGitRepo: boolean;
  branches: GitBranchInfo;
  suggestedDevCommand: string;
  suggestedVerifyCommand: string;
  detectedDesignSpec?: string;
}

export type RepoInspectResult =
  | RepoInspectResultOk
  | { ok: false; error: string };

export interface RepoImportCustomRequest {
  source: 'local' | 'git-url';
  pathOrUrl: string;
  cloneDir?: string;
  branch: string;
  mode: 'in-place' | 'worktree';
  displayName?: string;
  devCommand?: string;
  verifyCommand?: string;
  designSpecPath?: string;
  designWritePolicy?: DesignWritePolicy;
}

export interface RepoImportCustomResultOk {
  ok: true;
  workspace: import('./workspace.js').WorkspaceCreated;
  profile: ProjectWorkbenchProfile;
}

export type RepoImportCustomResult =
  | RepoImportCustomResultOk
  | { ok: false; error: string };

export interface BranchSwitchRequest {
  workspacePath: string;
  branch: string;
  createIfMissing?: boolean;
}

export type BranchSwitchResult =
  | { ok: true; branch: string }
  | { ok: false; error: string };

export interface TurnCheckpoint {
  id: string;
  workspacePath: string;
  ref: string;
  label: string;
  createdAt: string;
  dirtyFiles: number;
}

export type CheckpointCreateResult =
  | { ok: true; checkpoint: TurnCheckpoint }
  | { ok: false; error: string };

export interface CheckpointRevertRequest {
  workspacePath: string;
  checkpointId: string;
  filePath?: string;
}

export type CheckpointRevertResult =
  | { ok: true; restored: string }
  | { ok: false; error: string };

export interface DiffGuardFile {
  path: string;
  added: number;
  deleted: number;
  totalLines: number;
  deletedRatio: number;
  isProtected: boolean;
  status: 'ok' | 'warning' | 'blocked';
  reason?: string;
}

export interface DiffGuardReport {
  workspacePath: string;
  branch: string;
  inspectedAt: string;
  files: DiffGuardFile[];
  hasRisk: boolean;
  summary: string;
}

export interface VerifyRunRequest {
  workspacePath: string;
  command?: string;
}

export interface VerifyRunResult {
  ok: boolean;
  command: string;
  exitCode: number;
  durationMs: number;
  output: string;
  ranAt: string;
}

export interface WorkbenchCommitRequest {
  workspacePath: string;
  message: string;
  push?: boolean;
}

export interface WorkbenchCommitResult {
  ok: boolean;
  commitSha?: string;
  branch?: string;
  message?: string;
  error?: string;
}

export interface ChromeWorkbenchSlot {
  projectName: string;
  activeTaskTitle?: string;
  repoLabel: string;
  branch: string;
  worktreeMode: 'in-place' | 'worktree';
  stage: WorkbenchStage;
  stageStatuses?: Partial<Record<WorkbenchStage, WorkbenchStageStatus>>;
  aiLabel: string;
  serverPort?: number;
  changedCount?: number;
  hasDiffRisk?: boolean;
  projectsRailOpen?: boolean;
}
