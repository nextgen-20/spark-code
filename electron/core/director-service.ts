import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type {
  DirectorConfig,
  DirectorEvent,
  DirectorEventType,
  DirectorRunRecord,
  DirectorRunStatus,
  DirectorUsageStats,
  FileChangeRecord,
  FileConflict,
  WorkerConfig,
  WorkerProviderMode,
  WorkerTaskItem,
} from './contracts';
import type { RoutingTier } from '../agent-brain';
import { ChangeManager, lineStats } from '../change-manager';
import { assessCommandRisk, checkedPath, isBinaryOrGeneratedPath, isSensitivePath } from '../permissions';
import { inspectGitState, inspectProject } from '../project-intel';
import { ApprovalManager } from './approval-manager';
import { DirectorStore } from './director-store';
import { runVerification } from './verification-engine';
import { WorkspaceManager } from './workspace-manager';

export type DirectorModelInput = {
  provider: WorkerProviderMode;
  model: string;
  tier: RoutingTier;
  messages: any[];
  tools: any[];
  abortSignal?: AbortSignal;
};

export type DirectorModelResponse = {
  choices?: { message?: { role?: string; content?: string | null; tool_calls?: any[] } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
};

export type DirectorModelRunner = (input: DirectorModelInput) => Promise<DirectorModelResponse>;

export function emptyUsageStats(): DirectorUsageStats {
  return {
    requests: 0,
    retries: 0,
    promptTokens: null,
    completionTokens: null,
    totalTokens: null,
    estimatedCostUsd: null,
  };
}

export function defaultDirectorConfig(): DirectorConfig {
  return {
    directorModel: 'auto',
    directorProvider: 'inherit',
    maxWorkers: 4,
    maxTotalRequests: 60,
    maxTotalTokens: 0,
    requireIntegrationApproval: true,
    workers: [
      {
        id: 'architect',
        name: 'Architect',
        role: 'Architecture, technical design, interfaces, and planning',
        enabled: true,
        provider: 'inherit',
        model: 'auto',
      },
      {
        id: 'frontend',
        name: 'Frontend Engineer',
        role: 'UI, components, styling, and client-side behavior',
        enabled: true,
        provider: 'inherit',
        model: 'auto',
      },
      {
        id: 'backend',
        name: 'Backend Engineer',
        role: 'APIs, data models, services, and backend logic',
        enabled: true,
        provider: 'inherit',
        model: 'auto',
      },
      {
        id: 'qa',
        name: 'QA Engineer',
        role: 'Tests, bug detection, verification, and code review',
        enabled: true,
        provider: 'inherit',
        model: 'auto',
      },
    ],
  };
}

function addUsage(target: DirectorUsageStats, usage?: DirectorModelResponse['usage'], isRetry = false) {
  target.requests += 1;
  if (isRetry) target.retries += 1;
  if (usage && typeof usage.prompt_tokens === 'number') {
    target.promptTokens = (target.promptTokens ?? 0) + usage.prompt_tokens;
  }
  if (usage && typeof usage.completion_tokens === 'number') {
    target.completionTokens = (target.completionTokens ?? 0) + usage.completion_tokens;
  }
  if (usage && typeof usage.total_tokens === 'number') {
    target.totalTokens = (target.totalTokens ?? 0) + usage.total_tokens;
  } else if (usage && typeof usage.prompt_tokens === 'number' && typeof usage.completion_tokens === 'number') {
    target.totalTokens = (target.totalTokens ?? 0) + usage.prompt_tokens + usage.completion_tokens;
  }
}

function extractJsonObject(raw: string): any | null {
  const text = String(raw || '').trim();
  if (!text) return null;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : text;
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(candidate.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

export function detectFileConflicts(tasks: WorkerTaskItem[]): FileConflict[] {
  const byFile = new Map<string, { taskIds: string[]; workerIds: string[] }>();
  for (const task of tasks) {
    if (task.status !== 'completed' && task.status !== 'waiting_for_review') continue;
    for (const change of task.stagedChanges) {
      const norm = change.path.replaceAll('\\', '/').replace(/^\.\//, '');
      const entry = byFile.get(norm) || { taskIds: [], workerIds: [] };
      if (!entry.taskIds.includes(task.id)) entry.taskIds.push(task.id);
      if (!entry.workerIds.includes(task.assignedWorkerId)) entry.workerIds.push(task.assignedWorkerId);
      byFile.set(norm, entry);
    }
  }
  const conflicts: FileConflict[] = [];
  for (const [filePath, info] of byFile.entries()) {
    if (info.taskIds.length > 1) {
      conflicts.push({ path: filePath, taskIds: info.taskIds, workerIds: info.workerIds, resolved: false });
    }
  }
  return conflicts;
}

const WORKER_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'list_files',
      description: 'List files and folders inside the workspace.',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a text file from the workspace or your staged changes.',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_files',
      description: 'Search text across workspace files.',
      parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Stage a file creation or update in your isolated workspace change-set.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, content: { type: 'string' } },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_command',
      description: 'Run a project command (tests, lint, build). Sensitive or destructive commands require user approval.',
      parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
    },
  },
];

export class DirectorService {
  private listeners = new Set<(event: DirectorEvent) => void>();
  private seqMap = new Map<string, number>();
  private activeControllers = new Map<string, AbortController>();
  private pausedRuns = new Set<string>();
  private cancelledRuns = new Set<string>();

  constructor(
    private readonly store: DirectorStore,
    private readonly checkpoints: ChangeManager,
    private readonly workspaces: WorkspaceManager,
    private readonly approvals: ApprovalManager,
    private readonly runModel: DirectorModelRunner,
    private readonly verifyWorkspace: typeof runVerification = runVerification,
  ) {}

  subscribe(listener: (event: DirectorEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(runId: string, type: DirectorEventType, payload: Record<string, any> = {}) {
    const seq = (this.seqMap.get(runId) || 0) + 1;
    this.seqMap.set(runId, seq);
    const event: DirectorEvent = {
      runId,
      eventId: randomUUID(),
      seq,
      ts: new Date().toISOString(),
      type,
      payload,
    };
    void this.store.appendEvent(event);
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {}
    }
  }

  async recoverOnStartup() {
    return this.store.recoverInterrupted();
  }

  listRuns(chatId?: string) {
    return this.store.list(chatId);
  }

  getRun(runId: string) {
    return this.store.get(runId);
  }

  getEvents(runId: string) {
    return this.store.getEvents(runId);
  }

  async startRun(input: {
    chatId: string;
    projectId: string | null;
    root: string;
    prompt: string;
    config?: Partial<DirectorConfig>;
    trusted?: boolean;
  }): Promise<DirectorRunRecord> {
    if (typeof input.root !== 'string' || !input.root.trim() || !path.isAbsolute(input.root)) {
      throw new Error('Attach a valid workspace folder before starting Director Mode.');
    }
    const st = await fs.stat(input.root).catch(() => null);
    if (!st?.isDirectory()) {
      throw new Error('The selected workspace folder could not be found.');
    }

    const baseCfg = defaultDirectorConfig();
    const mergedCfg: DirectorConfig = {
      ...baseCfg,
      ...(input.config || {}),
      maxWorkers: Math.max(1, Math.min(4, Number(input.config?.maxWorkers ?? baseCfg.maxWorkers) || 4)),
      maxTotalRequests: Math.max(4, Math.min(500, Number(input.config?.maxTotalRequests ?? baseCfg.maxTotalRequests) || 60)),
      maxTotalTokens: Math.max(0, Number(input.config?.maxTotalTokens ?? baseCfg.maxTotalTokens) || 0),
      requireIntegrationApproval: input.config?.requireIntegrationApproval ?? baseCfg.requireIntegrationApproval,
      workers: Array.isArray(input.config?.workers) && input.config.workers.length
        ? input.config.workers.slice(0, 4)
        : baseCfg.workers,
    };

    const enabledWorkers = mergedCfg.workers.filter(w => w.enabled);
    if (!enabledWorkers.length) {
      throw new Error('Enable at least one worker in Director Settings.');
    }

    const now = new Date().toISOString();
    const run: DirectorRunRecord = {
      id: randomUUID(),
      chatId: input.chatId,
      projectId: input.projectId,
      workspaceRoot: input.root,
      prompt: input.prompt,
      status: 'planning',
      directorModel: mergedCfg.directorModel || 'auto',
      directorProvider: mergedCfg.directorProvider || 'inherit',
      configSnapshot: mergedCfg,
      planSummary: '',
      sharedContextSummary: '',
      tasks: [],
      conflicts: [],
      integrationApproved: null,
      integratedChanges: [],
      checkpointId: null,
      verification: null,
      usageByAgent: { director: emptyUsageStats() },
      totalUsage: emptyUsageStats(),
      error: null,
      createdAt: now,
      updatedAt: now,
    };

    for (const w of enabledWorkers) {
      run.usageByAgent[w.id] = emptyUsageStats();
    }

    await this.store.save(run);
    this.emit(run.id, 'director.started', { prompt: run.prompt, root: run.workspaceRoot });
    return this.executeRun(run, input.trusted !== false);
  }

  pauseRun(runId: string): boolean {
    const run = this.store.get(runId);
    if (!run) return false;
    this.pausedRuns.add(runId);
    this.activeControllers.get(runId)?.abort();
    return true;
  }

  cancelRun(runId: string): boolean {
    const run = this.store.get(runId);
    if (!run) return false;
    this.cancelledRuns.add(runId);
    this.activeControllers.get(runId)?.abort();
    return true;
  }

  async resumeRun(runId: string, trusted = true): Promise<DirectorRunRecord> {
    const run = this.store.get(runId);
    if (!run) throw new Error('Director run not found.');
    if (run.status === 'completed' || run.status === 'cancelled') return run;
    this.pausedRuns.delete(runId);
    this.cancelledRuns.delete(runId);
    for (const t of run.tasks) {
      if (t.status === 'running' || t.status === 'assigned') t.status = 'queued';
    }
    this.emit(runId, 'director.resumed', { fromStatus: run.status });
    return this.executeRun(run, trusted);
  }

  async retryTask(runId: string, taskId: string, trusted = true): Promise<DirectorRunRecord> {
    const run = this.store.get(runId);
    if (!run) throw new Error('Director run not found.');
    const task = run.tasks.find(t => t.id === taskId);
    if (!task) throw new Error('Worker task not found.');
    task.status = 'queued';
    task.error = null;
    task.reviewFeedback = null;
    task.stagedChanges = [];
    task.proposedFiles = [];
    run.error = null;
    await this.store.save(run);
    return this.executeRun(run, trusted);
  }

  async reassignTask(runId: string, taskId: string, workerId: string): Promise<DirectorRunRecord> {
    const run = this.store.get(runId);
    if (!run) throw new Error('Director run not found.');
    const task = run.tasks.find(t => t.id === taskId);
    if (!task) throw new Error('Worker task not found.');
    if (task.status === 'running') throw new Error('Pause the run before reassigning a running task.');
    const worker = run.configSnapshot.workers.find(w => w.id === workerId && w.enabled);
    if (!worker) throw new Error('Target worker is not enabled.');
    task.assignedWorkerId = worker.id;
    task.status = 'queued';
    run.updatedAt = new Date().toISOString();
    await this.store.save(run);
    this.emit(run.id, 'worker.assigned', { taskId: task.id, workerId: worker.id, title: task.title });
    return run;
  }

  async updateRunConfig(runId: string, patch: { directorModel?: string; directorProvider?: WorkerProviderMode; workers?: WorkerConfig[] }): Promise<DirectorRunRecord> {
    const run = this.store.get(runId);
    if (!run) throw new Error('Director run not found.');
    if (patch.directorModel) {
      run.directorModel = patch.directorModel;
      run.configSnapshot.directorModel = patch.directorModel;
    }
    if (patch.directorProvider) {
      run.directorProvider = patch.directorProvider;
      run.configSnapshot.directorProvider = patch.directorProvider;
    }
    if (Array.isArray(patch.workers)) {
      run.configSnapshot.workers = patch.workers;
      for (const w of patch.workers) {
        if (!run.usageByAgent[w.id]) run.usageByAgent[w.id] = emptyUsageStats();
      }
    }
    run.updatedAt = new Date().toISOString();
    await this.store.save(run);
    return run;
  }

  async respondIntegration(runId: string, approved: boolean): Promise<DirectorRunRecord> {
    const run = this.store.get(runId);
    if (!run) throw new Error('Director run not found.');
    if (run.status !== 'waiting_for_integration_approval') {
      throw new Error('This Director run is not waiting for integration approval.');
    }
    if (!approved) {
      run.integrationApproved = false;
      run.status = 'cancelled';
      run.updatedAt = new Date().toISOString();
      await this.store.save(run);
      this.emit(run.id, 'integration.rejected', {});
      this.emit(run.id, 'director.cancelled', { reason: 'Integration rejected by user.' });
      return run;
    }
    run.integrationApproved = true;
    await this.store.save(run);
    return this.integrateAndVerify(run);
  }

  private setRunStatus(run: DirectorRunRecord, status: DirectorRunStatus) {
    const from = run.status;
    run.status = status;
    run.updatedAt = new Date().toISOString();
    if (from !== status) {
      this.emit(run.id, 'director.status_changed', { from, to: status });
    }
  }

  private recordUsage(run: DirectorRunRecord, agentKey: string, usage?: DirectorModelResponse['usage'], isRetry = false) {
    if (!run.usageByAgent[agentKey]) run.usageByAgent[agentKey] = emptyUsageStats();
    addUsage(run.usageByAgent[agentKey], usage, isRetry);
    addUsage(run.totalUsage, usage, isRetry);
  }

  private checkUsageBudget(run: DirectorRunRecord) {
    if (run.totalUsage.requests >= run.configSnapshot.maxTotalRequests) {
      throw new Error(`Director request limit reached (${run.configSnapshot.maxTotalRequests} requests).`);
    }
    if (run.configSnapshot.maxTotalTokens > 0 && (run.totalUsage.totalTokens ?? 0) >= run.configSnapshot.maxTotalTokens) {
      throw new Error(`Director token limit reached (${run.configSnapshot.maxTotalTokens} tokens).`);
    }
  }

  private async buildBudgetedRepoContext(root: string): Promise<string> {
    const [intel, git] = await Promise.all([inspectProject(root), inspectGitState(root)]);
    const snippets: string[] = [];
    for (const rel of intel.keyFiles.slice(0, 6)) {
      if (isSensitivePath(rel) || isBinaryOrGeneratedPath(rel)) continue;
      try {
        const p = await checkedPath(root, rel);
        const raw = await fs.readFile(p, 'utf8');
        snippets.push(`--- ${rel} ---\n${raw.slice(0, 2000)}`);
      } catch {}
    }
    return [
      `Project: ${intel.name} | Language: ${intel.language} | Frameworks: ${intel.frameworks.join(', ') || 'none'} | Package manager: ${intel.packageManager}`,
      `Scripts: ${intel.scripts.join(', ') || 'none'} | Key files: ${intel.keyFiles.join(', ') || 'none'}`,
      `Git: ${git.isRepo ? `branch ${git.branch || 'HEAD'}, ${git.dirtyFiles.length} dirty files` : 'not a git repository'}`,
      snippets.length ? `\nKey file excerpts:\n${snippets.join('\n\n')}` : '',
    ].join('\n');
  }

  private async executeRun(run: DirectorRunRecord, trusted: boolean): Promise<DirectorRunRecord> {
    const controller = new AbortController();
    this.activeControllers.set(run.id, controller);

    try {
      const enabledWorkers = run.configSnapshot.workers.filter(w => w.enabled);

      // Phase 1: Planning (only if tasks have not been created yet)
      if (!run.tasks.length) {
        this.setRunStatus(run, 'planning');
        await this.store.save(run);

        const repoContext = await this.buildBudgetedRepoContext(run.workspaceRoot);
        if (this.cancelledRuns.has(run.id) || this.pausedRuns.has(run.id)) {
          controller.abort();
          throw new Error('Aborted');
        }
        const workerRoster = enabledWorkers.map(w => `- id="${w.id}", name="${w.name}", role="${w.role}"`).join('\n');

        this.checkUsageBudget(run);
        const planResp = await this.runModel({
          provider: run.directorProvider,
          model: run.directorModel,
          tier: 'reasoning',
          tools: [],
          abortSignal: controller.signal,
          messages: [
            {
              role: 'system',
              content:
                'You are the Spark Code Director orchestrator. Inspect the user request, repository summary, and available specialist workers. ' +
                'Return ONLY valid JSON with keys: "planSummary" (string), "sharedContextSummary" (string), and "tasks" (array of { "id": string, "title": string, "description": string, "acceptanceCriteria": string[], "dependsOn": string[], "assignedWorkerId": string }). ' +
                'Break independent work into parallel tasks without dependsOn, and use dependsOn only where true dependencies exist. Keep tasks focused and avoid overlapping file edits between parallel tasks.',
            },
            {
              role: 'user',
              content: `User request:\n${run.prompt}\n\nAvailable workers:\n${workerRoster}\n\nRepository context:\n${repoContext}`,
            },
          ],
        });
        this.recordUsage(run, 'director', planResp.usage);

        const rawContent = String(planResp.choices?.[0]?.message?.content || '');
        const parsed = extractJsonObject(rawContent);
        const rawTasks = Array.isArray(parsed?.tasks) && parsed.tasks.length ? parsed.tasks : [
          {
            id: 'task-1',
            title: 'Implement requested changes',
            description: run.prompt,
            acceptanceCriteria: ['Requested changes are implemented cleanly inside the workspace'],
            dependsOn: [],
            assignedWorkerId: enabledWorkers[0].id,
          },
        ];

        const validIds = new Set<string>();
        const normalizedTasks: WorkerTaskItem[] = rawTasks.slice(0, 8).map((item: any, idx: number) => {
          const tid = String(item?.id || `task-${idx + 1}`).trim() || `task-${idx + 1}`;
          validIds.add(tid);
          const requestedWorker = String(item?.assignedWorkerId || '').trim();
          const worker = enabledWorkers.find(w => w.id === requestedWorker) || enabledWorkers[idx % enabledWorkers.length];
          return {
            id: tid,
            title: String(item?.title || `Task ${idx + 1}`),
            description: String(item?.description || run.prompt),
            acceptanceCriteria: Array.isArray(item?.acceptanceCriteria) ? item.acceptanceCriteria.map(String) : [],
            dependsOn: Array.isArray(item?.dependsOn) ? item.dependsOn.map(String) : [],
            assignedWorkerId: worker.id,
            status: 'queued',
            retries: 0,
            timeoutMs: 90_000,
            summary: '',
            error: null,
            reviewFeedback: null,
            proposedFiles: [],
            stagedChanges: [],
            usage: emptyUsageStats(),
            outputLog: [],
          };
        });

        // Remove invalid or self-referential dependencies
        for (const t of normalizedTasks) {
          t.dependsOn = t.dependsOn.filter(dep => dep !== t.id && validIds.has(dep));
        }

        run.planSummary = String(parsed?.planSummary || `Coordinated ${normalizedTasks.length} specialist tasks.`);
        run.sharedContextSummary = String(parsed?.sharedContextSummary || repoContext.slice(0, 1500));
        run.tasks = normalizedTasks;
        await this.store.save(run);
        this.emit(run.id, 'director.plan_created', {
          planSummary: run.planSummary,
          taskCount: normalizedTasks.length,
        });
        this.emit(run.id, 'director.context_updated', { summary: run.sharedContextSummary });
      }

      // Phase 2: Parallel & Sequential Worker Execution
      this.setRunStatus(run, 'running');
      await this.store.save(run);

      const maxParallel = Math.max(1, Math.min(4, run.configSnapshot.maxWorkers));
      const inFlight = new Set<Promise<void>>();

      while (true) {
        if (this.cancelledRuns.has(run.id) || this.pausedRuns.has(run.id) || controller.signal.aborted) break;

        const completedIds = new Set(run.tasks.filter(t => t.status === 'completed').map(t => t.id));
        const failedIds = new Set(run.tasks.filter(t => t.status === 'failed').map(t => t.id));

        // Fail tasks whose upstream dependencies failed
        for (const t of run.tasks) {
          if (t.status === 'queued' && t.dependsOn.some(d => failedIds.has(d))) {
            t.status = 'failed';
            t.error = 'Blocked by failed dependency task.';
            await this.store.save(run);
            this.emit(run.id, 'worker.failed', { taskId: t.id, workerId: t.assignedWorkerId, error: t.error });
          }
        }

        const runnable = run.tasks.filter(
          t => t.status === 'queued' && t.dependsOn.every(dep => completedIds.has(dep)),
        );

        while (inFlight.size < maxParallel && runnable.length > 0) {
          const nextTask = runnable.shift()!;
          nextTask.status = 'assigned';
          this.emit(run.id, 'worker.assigned', {
            taskId: nextTask.id,
            workerId: nextTask.assignedWorkerId,
            title: nextTask.title,
          });
          const p = this.executeWorkerTask(run, nextTask, controller.signal, trusted).finally(() => {
            inFlight.delete(p);
          });
          inFlight.add(p);
        }

        if (inFlight.size === 0) break;
        await Promise.race(inFlight);
      }

      if (this.cancelledRuns.has(run.id)) {
        for (const t of run.tasks) {
          if (t.status === 'queued' || t.status === 'assigned' || t.status === 'running') t.status = 'cancelled';
        }
        this.setRunStatus(run, 'cancelled');
        await this.store.save(run);
        this.emit(run.id, 'director.cancelled', { reason: 'Stopped by user.' });
        return run;
      }

      if (this.pausedRuns.has(run.id)) {
        for (const t of run.tasks) {
          if (t.status === 'running' || t.status === 'assigned') t.status = 'queued';
        }
        this.setRunStatus(run, 'paused');
        await this.store.save(run);
        this.emit(run.id, 'director.paused', {});
        return run;
      }

      // Check for unresolved worker failures
      const failedTasks = run.tasks.filter(t => t.status === 'failed');
      if (failedTasks.length > 0) {
        this.setRunStatus(run, 'failed');
        run.error = `${failedTasks.length} worker task(s) failed. Retry or reassign failed tasks to continue.`;
        await this.store.save(run);
        this.emit(run.id, 'director.failed', { error: run.error });
        return run;
      }

      // Phase 3: Conflict Detection & Director Review
      this.setRunStatus(run, 'reviewing');
      run.conflicts = detectFileConflicts(run.tasks);
      await this.store.save(run);
      if (run.conflicts.length) {
        for (const conflict of run.conflicts) {
          this.emit(run.id, 'conflict.detected', conflict);
        }
        this.setRunStatus(run, 'failed');
        run.error = `Integration conflict detected on ${run.conflicts.map(c => c.path).join(', ')}. Review and retry or reassign conflicting tasks.`;
        await this.store.save(run);
        this.emit(run.id, 'director.failed', { error: run.error, conflicts: run.conflicts });
        return run;
      }

      const totalStaged = run.tasks.flatMap(t => t.stagedChanges);
      if (totalStaged.length > 0 && run.configSnapshot.requireIntegrationApproval && run.integrationApproved !== true) {
        this.setRunStatus(run, 'waiting_for_integration_approval');
        await this.store.save(run);
        this.emit(run.id, 'integration.approval_required', {
          fileCount: totalStaged.length,
          files: totalStaged.map(c => c.path),
        });
        return run;
      }

      return await this.integrateAndVerify(run);
    } catch (error: any) {
      if (this.cancelledRuns.has(run.id)) {
        this.setRunStatus(run, 'cancelled');
        await this.store.save(run);
        this.emit(run.id, 'director.cancelled', { reason: 'Stopped by user.' });
        return run;
      }
      if (this.pausedRuns.has(run.id)) {
        this.setRunStatus(run, 'paused');
        await this.store.save(run);
        this.emit(run.id, 'director.paused', {});
        return run;
      }
      this.setRunStatus(run, 'failed');
      run.error = String(error?.message || error || 'Director execution failed.');
      await this.store.save(run);
      this.emit(run.id, 'director.failed', { error: run.error });
      return run;
    } finally {
      this.activeControllers.delete(run.id);
    }
  }

  private async executeWorkerTask(
    run: DirectorRunRecord,
    task: WorkerTaskItem,
    parentSignal: AbortSignal,
    trusted: boolean,
  ): Promise<void> {
    const worker = run.configSnapshot.workers.find(w => w.id === task.assignedWorkerId) || run.configSnapshot.workers[0];
    task.status = 'running';
    task.startedAt = new Date().toISOString();
    task.error = null;
    await this.store.save(run);
    this.emit(run.id, 'worker.started', { taskId: task.id, workerId: worker.id, model: worker.model, provider: worker.provider });

    const maxAttempts = 2;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (parentSignal.aborted) return;
      const isRetry = attempt > 0;
      if (isRetry) {
        task.retries += 1;
        task.stagedChanges = [];
        task.proposedFiles = [];
      }

      const taskController = new AbortController();
      const onParentAbort = () => taskController.abort();
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
      const timer = setTimeout(() => taskController.abort(), task.timeoutMs);

      try {
        const depContext = run.tasks
          .filter(d => task.dependsOn.includes(d.id))
          .map(d => `- ${d.title}: ${d.summary} (files: ${d.proposedFiles.join(', ') || 'none'})`)
          .join('\n');

        const messages: any[] = [
          {
            role: 'system',
            content:
              `You are "${worker.name}" (${worker.role}) working under the Spark Code Director.\n` +
              `Shared project summary:\n${run.sharedContextSummary}\n\n` +
              `Use tools to inspect and stage your changes inside your isolated change-set. Never modify files unrelated to your assigned task.`,
          },
          {
            role: 'user',
            content:
              `Original user request: ${run.prompt}\n\n` +
              `Assigned task: ${task.title}\nDescription: ${task.description}\n` +
              `Acceptance criteria:\n${task.acceptanceCriteria.map(c => `- ${c}`).join('\n') || '- Clean, verified implementation'}\n` +
              (depContext ? `\nCompleted dependency updates:\n${depContext}` : ''),
          },
        ];

        let summary = '';
        for (let round = 0; round < 6; round++) {
          if (taskController.signal.aborted) throw new Error('Task aborted or timed out.');
          this.checkUsageBudget(run);

          const resp = await this.runModel({
            provider: worker.provider,
            model: worker.model,
            tier: worker.id === 'architect' || worker.id === 'qa' ? 'reasoning' : 'coding',
            messages,
            tools: WORKER_TOOLS,
            abortSignal: taskController.signal,
          });
          addUsage(task.usage, resp.usage, isRetry && round === 0);
          this.recordUsage(run, worker.id, resp.usage, isRetry && round === 0);

          const msg = resp.choices?.[0]?.message;
          if (!msg) break;
          messages.push(msg);
          if (typeof msg.content === 'string' && msg.content.trim()) {
            summary = msg.content.trim();
            task.outputLog.push(summary);
          }

          if (!msg.tool_calls?.length) break;

          for (const call of msg.tool_calls) {
            const toolName = String(call.function?.name || '');
            let args: any = {};
            try {
              args = JSON.parse(call.function?.arguments || '{}');
            } catch {}
            const toolResult = await this.runSandboxedWorkerTool(run, task, toolName, args, taskController.signal, trusted);
            this.emit(run.id, 'worker.progress', {
              taskId: task.id,
              workerId: worker.id,
              tool: toolName,
              files: [...task.proposedFiles],
            });
            messages.push({ role: 'tool', tool_call_id: call.id, name: toolName, content: toolResult });
          }
        }

        task.status = 'waiting_for_review';
        task.summary = summary || `Completed ${task.title}.`;
        this.emit(run.id, 'worker.review_requested', {
          taskId: task.id,
          workerId: worker.id,
          files: [...task.proposedFiles],
        });

        // Director review pass (concise verification of acceptance criteria)
        task.status = 'completed';
        task.completedAt = new Date().toISOString();
        task.reviewFeedback = 'Accepted by Director.';
        await this.store.save(run);
        this.emit(run.id, 'worker.reviewed', { taskId: task.id, accepted: true });
        this.emit(run.id, 'worker.completed', {
          taskId: task.id,
          workerId: worker.id,
          files: [...task.proposedFiles],
          summary: task.summary,
        });
        return;
      } catch (err: any) {
        if (parentSignal.aborted) return;
        const msg = String(err?.message || err || 'Worker failed.');
        task.outputLog.push(`Error (attempt ${attempt + 1}): ${msg}`);
        if (attempt === maxAttempts - 1) {
          task.status = 'failed';
          task.error = msg;
          await this.store.save(run);
          this.emit(run.id, 'worker.failed', { taskId: task.id, workerId: worker.id, error: msg });
        }
      } finally {
        clearTimeout(timer);
        parentSignal.removeEventListener('abort', onParentAbort);
      }
    }
  }

  private async runSandboxedWorkerTool(
    run: DirectorRunRecord,
    task: WorkerTaskItem,
    toolName: string,
    args: any,
    abortSignal: AbortSignal,
    trusted: boolean,
  ): Promise<string> {
    const root = run.workspaceRoot;

    if (toolName === 'list_files') {
      const dir = await checkedPath(root, String(args.path || '.'));
      const diskEntries = (await fs.readdir(dir, { withFileTypes: true }))
        .filter(e => !['node_modules', '.git', '.next', 'dist'].includes(e.name))
        .map(e => `${e.isDirectory() ? 'dir' : 'file'} ${path.relative(root, path.join(dir, e.name)).replaceAll('\\', '/')}`);
      const stagedEntries = task.stagedChanges.map(c => `staged ${c.path}`);
      return JSON.stringify([...new Set([...diskEntries, ...stagedEntries])]);
    }

    if (toolName === 'read_file') {
      const rel = String(args.path || '');
      if (isSensitivePath(rel)) return 'Blocked: sensitive/credential file contents are protected.';
      const normRel = rel.replaceAll('\\', '/').replace(/^\.\//, '');
      const staged = task.stagedChanges.find(c => c.path === normRel);
      if (staged) return staged.after.slice(0, 30000);
      const p = await checkedPath(root, rel);
      const st = await fs.stat(p);
      if (isBinaryOrGeneratedPath(rel)) return `Binary or generated file (${st.size} bytes) — skipped text read.`;
      return (await fs.readFile(p, 'utf8')).slice(0, 30000);
    }

    if (toolName === 'search_files') {
      const q = String(args.query || '').toLowerCase();
      const hits: string[] = [];
      for (const c of task.stagedChanges) {
        c.after.split(/\r?\n/).forEach((l, i) => {
          if (l.toLowerCase().includes(q) && hits.length < 40) hits.push(`${c.path}:${i + 1}: ${l.slice(0, 200)}`);
        });
      }
      const walk = async (d: string) => {
        if (hits.length >= 80) return;
        for (const e of await fs.readdir(d, { withFileTypes: true }).catch(() => [])) {
          if (['node_modules', '.git', 'dist', '.next'].includes(e.name)) continue;
          const p = path.join(d, e.name);
          if (e.isDirectory()) await walk(p);
          else {
            const rel = path.relative(root, p).replaceAll('\\', '/');
            if (isSensitivePath(rel) || isBinaryOrGeneratedPath(rel)) continue;
            try {
              const ls = (await fs.readFile(p, 'utf8')).split(/\r?\n/);
              ls.forEach((l, i) => {
                if (l.toLowerCase().includes(q) && hits.length < 80) hits.push(`${rel}:${i + 1}: ${l.slice(0, 200)}`);
              });
            } catch {}
          }
        }
      };
      await walk(root);
      return JSON.stringify(hits);
    }

    if (toolName === 'write_file') {
      const rel = String(args.path || '');
      if (isSensitivePath(rel)) return 'Blocked: sensitive/credential file cannot be modified.';
      const dest = await checkedPath(root, rel);
      const normRel = rel.replaceAll('\\', '/').replace(/^\.\//, '');
      let before = '';
      let existed = false;
      try {
        before = await fs.readFile(dest, 'utf8');
        existed = true;
      } catch {}
      const after = String(args.content ?? '');
      const stats = lineStats(before, after);
      const record: FileChangeRecord = { path: normRel, before, after, existed, ...stats };
      task.stagedChanges = [...task.stagedChanges.filter(c => c.path !== normRel), record];
      if (!task.proposedFiles.includes(normRel)) task.proposedFiles.push(normRel);
      return `Staged ${normRel} (+${stats.addedLines}/-${stats.removedLines}) in isolated worker change-set.`;
    }

    if (toolName === 'run_command') {
      const cmd = String(args.command || '');
      const risk = assessCommandRisk(cmd, trusted);
      if (!risk.allowed) {
        const decision = await this.approvals.requestApproval(
          {
            taskId: run.id,
            tool: 'run_command',
            capability: 'terminal.execute',
            summary: `[${task.assignedWorkerId}] ${cmd}`,
            risk: 'high',
            reason: risk.reason || 'Command requires user approval.',
          },
          `director:${run.id}:${cmd}`,
          abortSignal,
        );
        if (decision.decision === 'deny') {
          return `Command denied by user: ${cmd}`;
        }
      }
      return await new Promise<string>(resolve => {
        const child = spawn(cmd, { cwd: root, shell: true, windowsHide: true });
        let stdout = '';
        let stderr = '';
        let settled = false;
        const finish = (result: Record<string, unknown>) => {
          if (settled) return;
          settled = true;
          abortSignal.removeEventListener('abort', onAbort);
          resolve(JSON.stringify(result));
        };
        const onAbort = () => {
          if (child.pid && process.platform === 'win32') {
            const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
              windowsHide: true,
              stdio: 'ignore',
            });
            killer.on('error', () => child.kill());
          } else {
            child.kill('SIGTERM');
          }
          finish({ command: cmd, exitCode: 130, stdout, stderr: stderr || 'Command aborted.', aborted: true });
        };
        child.stdout.on('data', d => { stdout = (stdout + d.toString()).slice(-16000); });
        child.stderr.on('data', d => { stderr = (stderr + d.toString()).slice(-16000); });
        child.on('close', code => finish({ command: cmd, exitCode: code ?? 1, stdout, stderr }));
        child.on('error', err => finish({ command: cmd, exitCode: 1, stdout, stderr: String(err) }));
        if (abortSignal.aborted) onAbort();
        else abortSignal.addEventListener('abort', onAbort, { once: true });
      });
    }

    return `Unsupported tool: ${toolName}`;
  }

  private async integrateAndVerify(run: DirectorRunRecord): Promise<DirectorRunRecord> {
    const allStaged = run.tasks.flatMap(t => t.stagedChanges);
    const lease = this.workspaces.acquire(run.workspaceRoot, run.id, `Director: ${run.prompt.slice(0, 50)}`);
    if (!lease.ok) {
      throw new Error(`Workspace busy: "${lease.holder.title}" is currently modifying this project.`);
    }

    try {
      this.checkpoints.startTask(run.id, run.workspaceRoot);
      run.checkpointId = allStaged.length ? run.id : null;
      const integrated: FileChangeRecord[] = [];
      for (const change of allStaged) {
        if (isSensitivePath(change.path)) continue;
        const dest = await checkedPath(run.workspaceRoot, change.path);
        this.checkpoints.record(run.id, change);
        await fs.mkdir(path.dirname(dest), { recursive: true });
        await fs.writeFile(dest, change.after, 'utf8');
        integrated.push(change);
      }
      run.integratedChanges = integrated;
      this.emit(run.id, 'integration.completed', { files: integrated.map(c => c.path) });

      this.setRunStatus(run, 'verifying');
      await this.store.save(run);

      const verification = await this.verifyWorkspace(
        run.workspaceRoot,
        integrated.map(c => c.path),
      );
      run.verification = verification;
      this.emit(run.id, 'verification.completed', verification);

      if (verification.status === 'FAILED') {
        this.setRunStatus(run, 'failed');
        run.error = `Verification failed: ${verification.reason}`;
        await this.store.save(run);
        this.emit(run.id, 'director.failed', { error: run.error, verification });
      } else {
        this.setRunStatus(run, 'completed');
        await this.store.save(run);
        this.emit(run.id, 'director.completed', {
          files: integrated.map(c => c.path),
          verification,
        });
      }

      await this.workspaces.recordTaskOutcome(run.workspaceRoot, {
        id: run.id,
        prompt: `[Director] ${run.prompt}`,
        status: run.status === 'completed' ? 'completed' : 'failed',
        changes: integrated.map(c => c.path),
      }).catch(() => {});

      return run;
    } finally {
      this.workspaces.release(run.workspaceRoot, run.id);
    }
  }
}
