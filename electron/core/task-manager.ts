import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { PermissionDecision, TaskEvent, TaskRecord, TaskStatus } from './contracts';
import type { EventBus } from './event-bus';
import type { TaskStore } from './task-store';
import type { WorkspaceManager } from './workspace-manager';
import type { ApprovalManager } from './approval-manager';
import type { ChangeManager } from '../change-manager';
import { analyzeRequest, buildSystemPrompt, selectToolsForBrain, type RoutingTier } from '../agent-brain';
import { assessCommandRisk, resolveCapabilities, type CapabilitySet } from '../permissions';
import { inspectGitState } from '../project-intel';
import { runVerification } from './verification-engine';

export type ModelRunner = (params: {
  messages: any[];
  tools: any[];
  model?: string;
  tier: RoutingTier;
  abortSignal: AbortSignal;
  onDelta: (delta: string) => void;
}) => Promise<any>;

export type ToolExecutor = (params: {
  name: string;
  args: any;
  root: string;
  chatId: string;
  taskId: string;
  capabilities: CapabilitySet;
  allowedTools: Set<string>;
  dirtyFiles: Set<string>;
  workspaceTrusted: boolean;
  onCommandStart: (commandId: string, command: string) => void;
  onCommandOutput: (commandId: string, stream: 'stdout' | 'stderr', text: string) => void;
  onCommandComplete: (commandId: string, exitCode: number | null, durationMs: number) => void;
  onFileChanged: (filePath: string, addedLines: number, removedLines: number) => void;
  registerProcess: (child: ChildProcessWithoutNullStreams) => void;
  unregisterProcess: (child: ChildProcessWithoutNullStreams) => void;
}) => Promise<string>;

export type StartTaskInput = {
  chatId: string;
  projectId: string | null;
  root: string;
  prompt: string;
  history: { role: string; content: string }[];
  model: string;
  provider?: string;
  trusted?: boolean;
};

export class TaskManager {
  private activeControllers = new Map<string, { controller: AbortController; processes: Set<ChildProcessWithoutNullStreams> }>();

  constructor(
    private readonly bus: EventBus,
    private readonly store: TaskStore,
    private readonly checkpoints: ChangeManager,
    private readonly workspaces: WorkspaceManager,
    private readonly approvals: ApprovalManager,
    private readonly toolDefinitions: any[],
    private readonly runModel: ModelRunner,
    private readonly executeTool: ToolExecutor,
  ) {
    this.bus.subscribe(event => {
      void this.store.appendEvent(event);
    });
  }

  async recoverOnStartup(): Promise<TaskRecord[]> {
    const recovered = await this.store.recoverInterrupted();
    for (const task of recovered) {
      this.bus.publish(task.id, 'task.interrupted', { reason: task.error || 'Interrupted on restart.' });
    }
    return recovered;
  }

  listTasks(chatId?: string): TaskRecord[] {
    return this.store.list(chatId);
  }

  getTask(taskId: string): TaskRecord | null {
    return this.store.get(taskId);
  }

  async getTaskEvents(taskId: string): Promise<TaskEvent[]> {
    return this.store.getEvents(taskId);
  }

  listPendingApprovals() {
    return this.approvals.listPending();
  }

  respondApproval(decision: PermissionDecision) {
    const req = this.approvals.respond(decision);
    if (req) {
      this.bus.publish(req.taskId, 'permission.responded', {
        approvalId: decision.approvalId,
        decision: decision.decision,
        scope: decision.scope,
      });
    }
    return !!req;
  }

  cancelTask(taskId: string): boolean {
    const run = this.activeControllers.get(taskId);
    if (!run) return false;
    run.controller.abort();
    for (const child of run.processes) {
      try { child.kill(); } catch {}
    }
    this.approvals.clearTask(taskId);
    return true;
  }

  async resumeWithWorkspace(taskId: string, root: string, projectId: string | null, history: { role: string; content: string }[] = []): Promise<TaskRecord> {
    const existing = this.store.get(taskId);
    if (!existing) throw new Error('Task not found.');
    if (typeof root !== 'string' || !root.trim() || !path.isAbsolute(root)) {
      throw new Error('Select a valid workspace folder first.');
    }
    return this.executeTaskRecord(existing, {
      chatId: existing.chatId,
      projectId,
      root,
      prompt: existing.prompt,
      history,
      model: existing.selectedModel,
      provider: existing.provider,
      trusted: true,
    });
  }

  async startTask(input: StartTaskInput): Promise<TaskRecord> {
    const hasWorkspace = typeof input.root === 'string' && input.root.trim().length > 0 && path.isAbsolute(input.root);
    if (hasWorkspace) {
      const st = await fs.stat(input.root).catch(() => null);
      if (!st?.isDirectory()) throw new Error('The selected workspace folder could not be found.');
    }

    const taskId = randomUUID();
    const now = new Date().toISOString();
    const task: TaskRecord = {
      id: taskId,
      chatId: input.chatId,
      projectId: input.projectId,
      workspaceRoot: hasWorkspace ? input.root : '',
      prompt: input.prompt,
      status: 'queued',
      createdAt: now,
      updatedAt: now,
      selectedModel: input.model || 'auto',
      provider: input.provider || 'auto',
      stages: [],
      changes: [],
      diffs: [],
      checkpointId: hasWorkspace ? taskId : null,
      verification: null,
      finalResponse: '',
      error: null,
      errorDetails: null,
      needsWorkspace: false,
      interrupted: false,
      cancelled: false,
    };
    return this.executeTaskRecord(task, input);
  }

  private async executeTaskRecord(task: TaskRecord, input: StartTaskInput): Promise<TaskRecord> {
    const taskId = task.id;
    const hasWorkspace = typeof input.root === 'string' && input.root.trim().length > 0 && path.isAbsolute(input.root);
    if (hasWorkspace) {
      const st = await fs.stat(input.root).catch(() => null);
      if (!st?.isDirectory()) throw new Error('The selected workspace folder could not be found.');
    }
    task.workspaceRoot = hasWorkspace ? input.root : '';
    task.projectId = input.projectId;
    task.checkpointId = hasWorkspace ? taskId : null;
    task.needsWorkspace = false;
    task.interrupted = false;
    task.cancelled = false;
    task.error = null;
    task.errorDetails = null;
    task.finalResponse = '';
    task.updatedAt = new Date().toISOString();

    if (hasWorkspace) {
      const lease = this.workspaces.acquire(input.root, taskId, input.prompt.slice(0, 60));
      if (!lease.ok) {
        throw new Error(`Workspace busy: "${lease.holder.title}" is currently modifying this project.`);
      }
    }

    await this.store.save(task);
    this.bus.publish(taskId, 'task.created', { chatId: task.chatId, prompt: task.prompt, workspaceRoot: task.workspaceRoot });

    const controller = new AbortController();
    const processes = new Set<ChildProcessWithoutNullStreams>();
    this.activeControllers.set(taskId, { controller, processes });

    const setStatus = async (to: TaskStatus) => {
      const from = task.status;
      if (from === to) return;
      task.status = to;
      task.updatedAt = new Date().toISOString();
      await this.store.save(task);
      this.bus.publish(taskId, 'task.state_changed', { from, to });
    };

    const startStage = (stage: string) => {
      if (!task.stages.includes(stage)) task.stages.push(stage);
      this.bus.publish(taskId, 'agent.stage_started', { stage });
    };

    const completeStage = (stage: string) => {
      this.bus.publish(taskId, 'agent.stage_completed', { stage });
    };

    try {
      this.bus.publish(taskId, 'task.started', { model: task.selectedModel });
      const plan = analyzeRequest(input.prompt, hasWorkspace);
      if (!hasWorkspace && plan.capabilities.needsWorkspace) {
        task.needsWorkspace = true;
        task.interrupted = true;
        task.finalResponse = 'To inspect or modify project files, attach a project folder to this chat.';
        await setStatus('interrupted');
        this.bus.publish(taskId, 'task.interrupted', { reason: 'Workspace required.', needsWorkspace: true });
        return task;
      }

      const isLightweight = plan.intent === 'conversation' || (plan.intent === 'coding_knowledge' && !plan.capabilities.needsWorkspace);
      const capabilities = resolveCapabilities(plan, hasWorkspace);
      const selectedTools = selectToolsForBrain(plan, this.toolDefinitions, hasWorkspace);
      const allowedTools = new Set(selectedTools.map(t => String(t.function?.name || '')));

      let dirtyFiles = new Set<string>();
      let projectContext = '';
      if (!isLightweight && hasWorkspace) {
        await setStatus('planning');
        startStage('Planning');
        this.checkpoints.startTask(taskId, input.root);
        const [mem, git] = await Promise.all([this.workspaces.loadMemory(input.root), inspectGitState(input.root)]);
        dirtyFiles = new Set(git.dirtyFiles);
        projectContext = `${this.workspaces.formatContext(mem)}\nGit: ${git.isRepo ? `branch ${git.branch || 'HEAD'}, ${git.dirtyFiles.length} dirty files` : 'not a git repo'}.`;
        completeStage('Planning');
      }

      await setStatus('running');
      if (!isLightweight) {
        startStage(hasWorkspace ? 'Executing task' : 'Generating response');
      }

      const basePrompt = buildSystemPrompt(plan, input.root, hasWorkspace);
      const systemPrompt = projectContext ? `${basePrompt}\n${projectContext}` : basePrompt;
      const recentHistory = Array.isArray(input.history) ? input.history.slice(-10) : [];
      const messages: any[] = [{ role: 'system', content: systemPrompt }, ...recentHistory, { role: 'user', content: input.prompt }];

      let answer = '';
      for (let round = 0; round < plan.maxRounds; round++) {
        if (controller.signal.aborted) break;
        const response = await this.runModel({
          messages,
          tools: selectedTools,
          model: input.model && input.model !== 'auto' ? input.model : undefined,
          tier: plan.routingTier,
          abortSignal: controller.signal,
          onDelta: delta => {
            answer += delta;
            task.finalResponse = answer;
            this.bus.publish(taskId, 'agent.message_delta', { text: delta });
          },
        });
        const msg = response?.choices?.[0]?.message;
        if (!msg) {
          if (!answer) answer = 'The model returned no message.';
          break;
        }
        messages.push(msg);
        if (typeof msg.content === 'string' && msg.content) {
          answer = msg.content;
          task.finalResponse = answer;
        }
        if (!hasWorkspace || !selectedTools.length || !msg.tool_calls?.length) break;

        for (const call of msg.tool_calls) {
          if (controller.signal.aborted) break;
          let args: any = {};
          try { args = JSON.parse(call.function?.arguments || '{}'); } catch {}
          const toolName = String(call.function?.name || '');

          if (toolName === 'run_command' || toolName === 'start_dev_server') {
            const cmd = String(args.command || '');
            const risk = assessCommandRisk(cmd, input.trusted !== false);
            if (!risk.allowed) {
              await setStatus('waiting_for_approval');
              this.bus.publish(taskId, 'permission.required', {
                tool: toolName,
                capability: 'terminal.execute',
                summary: cmd,
                risk: 'high',
                reason: risk.reason || 'Command requires user approval.',
              });
              const decision = await this.approvals.requestApproval(
                { taskId, tool: toolName, capability: 'terminal.execute', summary: cmd, risk: 'high', reason: risk.reason || 'Requires confirmation.' },
                `${toolName}:${cmd}`,
                controller.signal,
              );
              await setStatus('running');
              if (decision.decision === 'deny') {
                const denied = `User denied running command: ${cmd}`;
                this.bus.publish(taskId, 'tool.failed', { tool: toolName, error: denied });
                messages.push({ role: 'tool', tool_call_id: call.id, name: toolName, content: denied });
                continue;
              }
            }
          }

          this.bus.publish(taskId, 'tool.started', { tool: toolName, args });
          try {
            const output = await this.executeTool({
              name: toolName,
              args,
              root: input.root,
              chatId: input.chatId,
              taskId,
              capabilities,
              allowedTools,
              dirtyFiles,
              workspaceTrusted: input.trusted !== false,
              onCommandStart: (commandId, command) => this.bus.publish(taskId, 'command.started', { commandId, command }),
              onCommandOutput: (commandId, stream, text) => this.bus.publish(taskId, 'command.output', { commandId, stream, text }),
              onCommandComplete: (commandId, exitCode, durationMs) => this.bus.publish(taskId, 'command.completed', { commandId, exitCode, durationMs }),
              onFileChanged: (filePath, addedLines, removedLines) => this.bus.publish(taskId, 'file.changed', { path: filePath, addedLines, removedLines }),
              registerProcess: child => processes.add(child),
              unregisterProcess: child => processes.delete(child),
            });
            this.bus.publish(taskId, 'tool.completed', { tool: toolName });
            messages.push({ role: 'tool', tool_call_id: call.id, name: toolName, content: output.slice(0, 24000) });
          } catch (toolErr: any) {
            const msgErr = String(toolErr?.message || toolErr);
            this.bus.publish(taskId, 'tool.failed', { tool: toolName, error: msgErr });
            messages.push({ role: 'tool', tool_call_id: call.id, name: toolName, content: msgErr });
          }
          if (hasWorkspace) {
            task.diffs = this.checkpoints.getConsolidatedDiffs(taskId);
            task.changes = task.diffs.map(d => d.path);
          }
        }
      }

      completeStage(hasWorkspace ? 'Executing task' : 'Generating response');

      if (controller.signal.aborted) {
        task.interrupted = true;
        task.cancelled = true;
        task.finalResponse = answer || 'Task stopped by user.';
        await setStatus('interrupted');
        this.bus.publish(taskId, 'task.interrupted', { reason: 'Stopped by user.' });
        return task;
      }

      if (hasWorkspace && task.changes.length) {
        await setStatus('verifying');
        startStage('Verification');
        this.bus.publish(taskId, 'verification.started', { files: task.changes });
        const verification = await runVerification(input.root, task.changes);
        task.verification = verification;
        this.bus.publish(taskId, 'verification.completed', verification);
        completeStage('Verification');
      }

      task.finalResponse = answer || 'Done.';
      await setStatus('completed');
      this.bus.publish(taskId, 'task.completed', { changes: task.changes, verification: task.verification });
      if (hasWorkspace) {
        await this.workspaces.recordTaskOutcome(input.root, { id: taskId, prompt: task.prompt, status: 'completed', changes: task.changes });
      }
      return task;
    } catch (err: any) {
      if (hasWorkspace) {
        task.diffs = this.checkpoints.getConsolidatedDiffs(taskId);
        task.changes = task.diffs.map(d => d.path);
      }
      const message = String(err?.message || err || 'Task failed.');
      if (controller.signal.aborted || message.includes('Task stopped by user')) {
        task.interrupted = true;
        task.cancelled = true;
        task.error = 'Task stopped by user.';
        task.finalResponse = task.finalResponse || 'Task interrupted by user.';
        await setStatus('interrupted');
        this.bus.publish(taskId, 'task.interrupted', { reason: task.error });
      } else {
        task.error = message;
        task.errorDetails = String(err?.stack || message);
        await setStatus('failed');
        this.bus.publish(taskId, 'task.failed', { message, changes: task.changes });
      }
      if (hasWorkspace) {
        await this.workspaces.recordTaskOutcome(input.root, { id: taskId, prompt: task.prompt, status: task.status, changes: task.changes });
      }
      return task;
    } finally {
      this.activeControllers.delete(taskId);
      this.approvals.clearTask(taskId);
      if (hasWorkspace) this.workspaces.release(input.root, taskId);
    }
  }
}
