export type TaskStatus =
  | 'queued'
  | 'planning'
  | 'running'
  | 'waiting_for_approval'
  | 'verifying'
  | 'completed'
  | 'failed'
  | 'interrupted'
  | 'cancelled';

export type VerificationStatus = 'VERIFIED' | 'COMPLETED_UNVERIFIED' | 'FAILED';

export type VerificationEvidence = {
  name: string;
  command: string;
  argv: string[];
  exitCode: number | null;
  durationMs: number;
  status: 'PASS' | 'FAIL' | 'SKIPPED';
  outputTail: string;
  summary: string;
};

export type VerificationResult = {
  status: VerificationStatus;
  reason: string;
  checks: VerificationEvidence[];
};

export type FileChangeRecord = {
  path: string;
  before: string;
  after: string;
  existed: boolean;
  addedLines: number;
  removedLines: number;
  hadUserChanges?: boolean;
};

export type TaskEventType =
  | 'task.created'
  | 'task.started'
  | 'task.state_changed'
  | 'agent.stage_started'
  | 'agent.stage_completed'
  | 'agent.message_delta'
  | 'tool.started'
  | 'tool.completed'
  | 'tool.failed'
  | 'command.started'
  | 'command.output'
  | 'command.completed'
  | 'file.changed'
  | 'file.deleted'
  | 'file.renamed'
  | 'verification.started'
  | 'verification.completed'
  | 'permission.required'
  | 'permission.responded'
  | 'task.failed'
  | 'task.interrupted'
  | 'task.cancelled'
  | 'task.completed';

export type TaskEvent = {
  taskId: string;
  eventId: string;
  seq: number;
  ts: string;
  type: TaskEventType;
  payload: Record<string, any>;
};

export type PermissionRequest = {
  approvalId: string;
  taskId: string;
  tool: string;
  capability: string;
  summary: string;
  risk: 'medium' | 'high';
  reason: string;
};

export type PermissionDecision = {
  approvalId: string;
  decision: 'approve' | 'deny';
  scope: 'once' | 'task';
};

export type TaskRecord = {
  id: string;
  chatId: string;
  projectId: string | null;
  workspaceRoot: string;
  prompt: string;
  status: TaskStatus;
  createdAt: string;
  updatedAt: string;
  selectedModel: string;
  provider: string;
  stages: string[];
  changes: string[];
  diffs: FileChangeRecord[];
  checkpointId: string | null;
  verification: VerificationResult | null;
  finalResponse: string;
  error: string | null;
  errorDetails?: string | null;
  needsWorkspace?: boolean;
  interrupted: boolean;
  cancelled: boolean;
  previewUrl?: string;
};

export type ProjectMemory = {
  root: string;
  name: string;
  language: string;
  frameworks: string[];
  packageManager: string;
  scripts: string[];
  keyFiles: string[];
  recentTasks: { id: string; prompt: string; status: TaskStatus; changes: string[]; ts: string }[];
  decisions: string[];
  updatedAt: string;
};

export type WorkerProviderMode = 'inherit' | 'shared' | 'local' | 'external';

export type WorkerConfig = {
  id: string;
  name: string;
  role: string;
  enabled: boolean;
  provider: WorkerProviderMode;
  model: string;
};

export type DirectorConfig = {
  directorModel: string;
  directorProvider: WorkerProviderMode;
  maxWorkers: number;
  maxTotalRequests: number;
  maxTotalTokens: number;
  requireIntegrationApproval: boolean;
  workers: WorkerConfig[];
};

export type DirectorTaskStatus =
  | 'queued'
  | 'assigned'
  | 'running'
  | 'waiting_for_review'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type DirectorRunStatus =
  | 'idle'
  | 'planning'
  | 'running'
  | 'paused'
  | 'waiting_for_integration_approval'
  | 'reviewing'
  | 'verifying'
  | 'completed'
  | 'failed'
  | 'interrupted'
  | 'cancelled';

export type DirectorUsageStats = {
  requests: number;
  retries: number;
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  estimatedCostUsd: number | null;
};

export type WorkerTaskItem = {
  id: string;
  title: string;
  description: string;
  acceptanceCriteria: string[];
  dependsOn: string[];
  assignedWorkerId: string;
  status: DirectorTaskStatus;
  retries: number;
  timeoutMs: number;
  startedAt?: string;
  completedAt?: string;
  summary: string;
  error: string | null;
  reviewFeedback: string | null;
  proposedFiles: string[];
  stagedChanges: FileChangeRecord[];
  usage: DirectorUsageStats;
  outputLog: string[];
};

export type FileConflict = {
  path: string;
  taskIds: string[];
  workerIds: string[];
  resolved: boolean;
  resolutionNote?: string;
};

export type DirectorEventType =
  | 'director.started'
  | 'director.plan_created'
  | 'director.context_updated'
  | 'director.status_changed'
  | 'director.paused'
  | 'director.resumed'
  | 'director.cancelled'
  | 'worker.assigned'
  | 'worker.started'
  | 'worker.progress'
  | 'worker.completed'
  | 'worker.failed'
  | 'worker.review_requested'
  | 'worker.reviewed'
  | 'conflict.detected'
  | 'integration.approval_required'
  | 'integration.completed'
  | 'integration.rejected'
  | 'verification.completed'
  | 'director.completed'
  | 'director.failed';

export type DirectorEvent = {
  runId: string;
  eventId: string;
  seq: number;
  ts: string;
  type: DirectorEventType;
  payload: Record<string, any>;
};

export type DirectorRunRecord = {
  id: string;
  chatId: string;
  projectId: string | null;
  workspaceRoot: string;
  prompt: string;
  status: DirectorRunStatus;
  directorModel: string;
  directorProvider: WorkerProviderMode;
  configSnapshot: DirectorConfig;
  planSummary: string;
  sharedContextSummary: string;
  tasks: WorkerTaskItem[];
  conflicts: FileConflict[];
  integrationApproved: boolean | null;
  integratedChanges: FileChangeRecord[];
  checkpointId: string | null;
  verification: VerificationResult | null;
  usageByAgent: Record<string, DirectorUsageStats>;
  totalUsage: DirectorUsageStats;
  error: string | null;
  createdAt: string;
  updatedAt: string;
};
