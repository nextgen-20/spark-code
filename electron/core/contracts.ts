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
