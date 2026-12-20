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
  verifiedAtSha?: string;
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
  turnId?: string;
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
  files?: string[];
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

export type SpecFacetId = 'brief' | 'copy' | 'arch' | 'data' | 'sec' | 'crossapp';

export interface SpecItem {
  id: string;
  facet: SpecFacetId;
  label?: string;
  text: string;
  locked: boolean;
  struck: boolean;
  mark?: string;
  pin?: number;
  revised?: boolean;
  oldText?: string;
  answer?: string;
  aiAnswer?: string;
}

export interface SpecGraphNode {
  id: string;
  facet: SpecFacetId;
  title: string;
  subtitle?: string;
  group?: string;
  kind?: 'flow' | 'arch';
  locked: boolean;
  struck: boolean;
  mark?: string;
  pin?: number;
  revised?: boolean;
  aiAnswer?: string;
}

export interface SpecGraphEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string;
  targetHandle?: string;
  label?: string;
  /** Integration protocol label for cross-app/async edges (e.g. HTTP, Event, Webhook, RPC, SQL). */
  protocol?: string;
}

export interface SpecTechDecisionOption {
  id: string;
  label: string;
  summary: string;
  recommended?: boolean;
}

export interface SpecTechDecision {
  id: string;
  facet: SpecFacetId;
  topic: string;
  question: string;
  impact: string;
  options: SpecTechDecisionOption[];
  selectedOptionId?: string;
  locked: boolean;
  struck: boolean;
  mark?: string;
  pin?: number;
  revised?: boolean;
  answer?: string;
  aiAnswer?: string;
}

export interface SpecEntityField {
  id: string;
  name: string;
  type: string;
  pk?: boolean;
  fk?: boolean;
  locked: boolean;
  struck: boolean;
  mark?: string;
  pin?: number;
  revised?: boolean;
  oldType?: string;
  aiAnswer?: string;
}

export interface SpecEntity {
  id: string;
  name: string;
  scope: string;
  fields: SpecEntityField[];
}

export interface SpecTableRow {
  id: string;
  cells: string[];
  locked: boolean;
  struck: boolean;
  mark?: string;
  pin?: number;
  revised?: boolean;
  oldCells?: string[];
  answer?: string;
  aiAnswer?: string;
}

export interface SpecDocBlock {
  id: string;
  facet: SpecFacetId;
  kind: 'prose' | 'table' | 'callout';
  title?: string;
  tone?: 'info' | 'warn' | 'constraint';
  /** Multi-paragraph text separated by blank lines (\n\n) for prose/callout blocks. */
  body?: string;
  collapsedByDefault?: boolean;
  columns?: string[];
  rows?: SpecTableRow[];
  locked: boolean;
  struck: boolean;
  mark?: string;
  pin?: number;
  revised?: boolean;
  oldText?: string;
  answer?: string;
  aiAnswer?: string;
}

export interface LivingSpec {
  schemaVersion: 1;
  taskId: string;
  title: string;
  version: number;
  thesis: SpecItem;
  activeFacets: SpecFacetId[];
  items: SpecItem[];
  blocks?: SpecDocBlock[];
  flowNodes: SpecGraphNode[];
  flowEdges: SpecGraphEdge[];
  archNodes: SpecGraphNode[];
  archEdges: SpecGraphEdge[];
  crossAppNodes?: SpecGraphNode[];
  crossAppEdges?: SpecGraphEdge[];
  techDecisions?: SpecTechDecision[];
  entities: SpecEntity[];
  entityEdges: SpecGraphEdge[];
  excluded: string[];
  updatedAt: string;
}

export interface SpecLoadRequest {
  workspacePath: string;
  taskId: string;
  taskTitle?: string;
  summaryHint?: string;
  createIfMissing?: boolean;
}

export interface SpecSaveRequest {
  workspacePath: string;
  spec: LivingSpec;
}

export interface SpecChangedEvent {
  workspacePath: string;
  taskId?: string;
  updatedAt: string;
}

export interface CreateGithubRepoRequest {
  name: string;
  visibility?: 'public' | 'private';
  description?: string;
  parentDir?: string;
  scaffold?: 'web-starter' | 'empty';
  openInStudio?: boolean;
  localOnly?: boolean;
}

export type CreateGithubRepoResult =
  | {
      ok: true;
      repoName: string;
      repoUrl: string;
      localPath: string;
      branch: string;
      workspace: import('./workspace.js').WorkspaceCreated;
      profile: ProjectWorkbenchProfile;
    }
  | { ok: false; error: string };

export type TestFrameworkKind = 'bun' | 'vitest' | 'playwright' | 'node-test' | 'node-script' | 'jest' | 'unknown';

export interface DiscoveredTestCase {
  id: string;
  title: string;
  suite?: string;
  filePath: string;
  line: number;
  assertions: number;
  framework: TestFrameworkKind;
}

export interface DiscoveredTestFile {
  filePath: string;
  framework: TestFrameworkKind;
  cases: DiscoveredTestCase[];
  runCommand: string;
}

export interface TestDiscoveryResult {
  workspacePath: string;
  detectedRunner: TestFrameworkKind;
  suggestedCommand: string;
  files: DiscoveredTestFile[];
  totalCases: number;
  scannedAt: string;
}

export interface TestRunRequest {
  workspacePath: string;
  command?: string;
  filePath?: string;
  caseTitle?: string;
  runId?: string;
}

export interface TestStreamEvent {
  runId: string;
  workspacePath: string;
  kind: 'start' | 'chunk' | 'case' | 'done';
  command?: string;
  filePath?: string;
  chunk?: string;
  stream?: 'stdout' | 'stderr';
  caseResult?: {
    title: string;
    status: 'passed' | 'failed' | 'skipped';
    durationMs?: number;
  };
  ok?: boolean;
  exitCode?: number;
  durationMs?: number;
  ts: string;
}

export interface ReleaseCommitItem {
  sha: string;
  subject: string;
  relativeDate: string;
  author: string;
  refs?: string;
}

export interface ReleaseWorkflowRun {
  id: number;
  name: string;
  displayTitle: string;
  status: string;
  conclusion: string;
  branch: string;
  event: string;
  url: string;
  createdAt: string;
  updatedAt: string;
}

export interface ReleaseOverviewResult {
  workspacePath: string;
  repoSlug?: string;
  remoteUrl?: string;
  branch: string;
  ahead: number;
  behind: number;
  ghAuthed: boolean;
  pagesUrl?: string;
  workflows: ReleaseWorkflowRun[];
  recentCommits: ReleaseCommitItem[];
  tags: string[];
  inspectedAt: string;
  warning?: string;
}

export interface ReleaseTagRequest {
  workspacePath: string;
  tag: string;
  message?: string;
  push?: boolean;
}

export type ReleaseTagResult =
  | { ok: true; tag: string; pushed: boolean }
  | { ok: false; error: string };

export interface DeployLogRequest {
  workspacePath: string;
  kind: 'command' | 'gh-run-watch' | 'gh-run-log' | 'gh-run-rerun';
  command?: string;
  repoSlug?: string;
  runId?: number;
  failedOnly?: boolean;
}

export interface DeployStreamEvent {
  streamId: string;
  workspacePath: string;
  kind: 'start' | 'chunk' | 'done';
  source: 'command' | 'gh-run-watch' | 'gh-run-log' | 'gh-run-rerun';
  label?: string;
  runId?: number;
  chunk?: string;
  stream?: 'stdout' | 'stderr';
  ok?: boolean;
  exitCode?: number;
  durationMs?: number;
  ts: string;
}

export interface GhCliStatusResult {
  installed: boolean;
  authenticated: boolean;
  account?: string;
  installCommand: string;
  loginCommand: string;
  detail?: string;
}

export interface WorkbenchFileDiffRequest {
  workspacePath: string;
  filePath: string;
}

export interface WorkbenchFileDiffResult {
  ok: boolean;
  filePath: string;
  diff: string;
  truncated?: boolean;
  error?: string;
}

export interface WorkbenchCreatePrRequest {
  workspacePath: string;
  title: string;
  body?: string;
  baseBranch?: string;
}

export type WorkbenchCreatePrResult =
  | { ok: true; url: string; branch: string }
  | { ok: false; error: string };

export type PreviewHealthStatus = 'healthy' | 'offline' | 'runtime-error';

export interface PreviewViewportHealth {
  viewport: 'desktop' | 'mobile';
  status: PreviewHealthStatus;
  url: string;
  errorCode?: number;
  errorDescription?: string;
  errors: string[];
  fingerprint: string;
  updatedAt: number;
}

export interface PreviewHealthReport {
  workspacePath: string;
  desktop?: PreviewViewportHealth;
  mobile?: PreviewViewportHealth;
  updatedAt: number;
}

export interface PreviewHealthUpdateRequest {
  workspacePath: string;
  viewport: 'desktop' | 'mobile';
  status: PreviewHealthStatus;
  url: string;
  errorCode?: number;
  errorDescription?: string;
  errors: string[];
  fingerprint: string;
}
