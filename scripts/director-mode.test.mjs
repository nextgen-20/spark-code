import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const { DirectorStore } = await import('../dist-electron/core/director-store.js');
const { DirectorService, defaultDirectorConfig, detectFileConflicts } = await import('../dist-electron/core/director-service.js');
const { ChangeManager } = await import('../dist-electron/change-manager.js');
const { WorkspaceManager } = await import('../dist-electron/core/workspace-manager.js');
const { ApprovalManager } = await import('../dist-electron/core/approval-manager.js');

async function makeTempEnv() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'spark-dir-ws-'));
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'spark-dir-data-'));
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'demo', version: '1.0.0' }), 'utf8');
  return { root, data };
}

test('Director worker command is terminated when its AbortSignal fires', async () => {
  const { root, data } = await makeTempEnv();
  const service = new DirectorService(
    new DirectorStore(data),
    new ChangeManager(path.join(data, 'checkpoints')),
    new WorkspaceManager(path.join(data, 'memory')),
    new ApprovalManager(),
    async () => ({ choices: [{ message: { role: 'assistant', content: 'unused' } }] }),
  );
  const controller = new AbortController();
  const startedAt = Date.now();
  const pending = service.runSandboxedWorkerTool(
    { id: 'cancel-run', workspaceRoot: root },
    { assignedWorkerId: 'backend' },
    'run_command',
    { command: 'node -e "setTimeout(() => {}, 30000)"' },
    controller.signal,
    true,
  );
  setTimeout(() => controller.abort(), 100);
  const result = JSON.parse(await Promise.race([
    pending,
    new Promise((_, reject) => setTimeout(() => reject(new Error('Command did not stop after cancellation.')), 3000)),
  ]));
  assert.equal(result.aborted, true);
  assert.equal(result.exitCode, 130);
  assert.ok(Date.now() - startedAt < 3000);
});

test('DirectorService runs independent tasks in parallel, dependent tasks sequentially, requires integration approval, verifies, and supports undo', async () => {
  const { root, data } = await makeTempEnv();
  const store = new DirectorStore(data);
  const checkpoints = new ChangeManager(path.join(data, 'checkpoints'));
  const workspaces = new WorkspaceManager(path.join(data, 'memory'));
  const approvals = new ApprovalManager();

  const timeline = [];
  let activeWorkers = 0;
  let maxObservedParallel = 0;

  const service = new DirectorService(
    store,
    checkpoints,
    workspaces,
    approvals,
    async ({ messages, tools }) => {
      const sys = String(messages[0]?.content || '');
      const usr = String(messages[messages.length - 1]?.content || '');
      if (tools.length === 0) {
        return {
          choices: [{
            message: {
              role: 'assistant',
              content: JSON.stringify({
                planSummary: 'Build frontend and backend in parallel, then QA.',
                sharedContextSummary: 'Demo app with src/ui.ts and src/api.ts',
                tasks: [
                  { id: 't-ui', title: 'Build UI', description: 'Create src/ui.ts', acceptanceCriteria: ['exports ui'], dependsOn: [], assignedWorkerId: 'frontend' },
                  { id: 't-api', title: 'Build API', description: 'Create src/api.ts', acceptanceCriteria: ['exports api'], dependsOn: [], assignedWorkerId: 'backend' },
                  { id: 't-qa', title: 'QA Review', description: 'Create tests/smoke.txt', acceptanceCriteria: ['mentions ui and api'], dependsOn: ['t-ui', 't-api'], assignedWorkerId: 'qa' },
                ],
              }),
            },
          }],
          usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
        };
      }

      if (messages.some(m => m.role === 'tool')) {
        activeWorkers -= 1;
        return { choices: [{ message: { role: 'assistant', content: 'Task staged cleanly.' } }], usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 } };
      }

      activeWorkers += 1;
      maxObservedParallel = Math.max(maxObservedParallel, activeWorkers);
      await new Promise(r => setTimeout(r, 40));

      if (sys.includes('Frontend Engineer')) {
        timeline.push('ui');
        return {
          choices: [{
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{ id: 'c1', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: 'src/ui.ts', content: 'export const ui = true;\n' }) } }],
            },
          }],
        };
      }
      if (sys.includes('Backend Engineer')) {
        timeline.push('api');
        return {
          choices: [{
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{ id: 'c2', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: 'src/api.ts', content: 'export const api = true;\n' }) } }],
            },
          }],
        };
      }
      timeline.push('qa');
      assert.ok(usr.includes('src/ui.ts') && usr.includes('src/api.ts'), 'Dependent QA task should receive upstream file updates');
      return {
        choices: [{
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [{ id: 'c3', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: 'tests/smoke.txt', content: 'verified\n' }) } }],
          },
        }],
      };
    },
    async (_root, files) => ({ status: 'VERIFIED', reason: `Checked ${files.length} files`, checks: [] }),
  );

  const run = await service.startRun({
    chatId: 'c1',
    projectId: 'p1',
    root,
    prompt: 'Build UI, API, and QA check',
    config: defaultDirectorConfig(),
  });

  assert.equal(run.status, 'waiting_for_integration_approval');
  assert.equal(maxObservedParallel, 2, 'Independent tasks must run in parallel');
  assert.equal(timeline[2], 'qa', 'Dependent QA task must run after parallel tasks');

  // Files must not be written to disk until integration is approved
  await assert.rejects(() => fs.readFile(path.join(root, 'src/ui.ts'), 'utf8'));

  const completed = await service.respondIntegration(run.id, true);
  assert.equal(completed.status, 'completed');
  assert.equal(completed.verification?.status, 'VERIFIED');
  assert.equal(await fs.readFile(path.join(root, 'src/ui.ts'), 'utf8'), 'export const ui = true;\n');
  assert.equal(await fs.readFile(path.join(root, 'src/api.ts'), 'utf8'), 'export const api = true;\n');
  assert.ok((completed.totalUsage.totalTokens ?? 0) > 0);

  // Undo integration restores workspace
  await checkpoints.undoTask(run.id);
  await assert.rejects(() => fs.readFile(path.join(root, 'src/ui.ts'), 'utf8'));
});

test('DirectorService detects overlapping file modifications and blocks unsafe integration', async () => {
  const { root, data } = await makeTempEnv();
  const store = new DirectorStore(data);
  const service = new DirectorService(
    store,
    new ChangeManager(path.join(data, 'checkpoints')),
    new WorkspaceManager(path.join(data, 'memory')),
    new ApprovalManager(),
    async ({ messages, tools }) => {
      if (!tools.length) {
        return {
          choices: [{
            message: {
              role: 'assistant',
              content: JSON.stringify({
                planSummary: 'Two tasks editing same file',
                sharedContextSummary: 'shared.txt',
                tasks: [
                  { id: 't1', title: 'Edit A', description: 'Write shared.txt', acceptanceCriteria: [], dependsOn: [], assignedWorkerId: 'frontend' },
                  { id: 't2', title: 'Edit B', description: 'Write shared.txt', acceptanceCriteria: [], dependsOn: [], assignedWorkerId: 'backend' },
                ],
              }),
            },
          }],
        };
      }
      if (messages.some(m => m.role === 'tool')) {
        return { choices: [{ message: { role: 'assistant', content: 'Done' } }] };
      }
      return {
        choices: [{
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [{ id: 'c1', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: 'shared.txt', content: 'conflict\n' }) } }],
          },
        }],
      };
    },
  );

  const run = await service.startRun({ chatId: 'c2', projectId: null, root, prompt: 'Conflict test' });
  assert.equal(run.status, 'failed');
  assert.equal(run.conflicts.length, 1);
  assert.equal(run.conflicts[0].path, 'shared.txt');
  assert.equal(detectFileConflicts(run.tasks).length, 1);
});

test('DirectorService handles worker failure, retry, reassignment, workspace isolation, and approval enforcement', async () => {
  const { root, data } = await makeTempEnv();
  const store = new DirectorStore(data);
  const approvals = new ApprovalManager();
  let failFrontend = true;

  const service = new DirectorService(
    store,
    new ChangeManager(path.join(data, 'checkpoints')),
    new WorkspaceManager(path.join(data, 'memory')),
    approvals,
    async ({ messages, tools }) => {
      const sys = String(messages[0]?.content || '');
      if (!tools.length) {
        return {
          choices: [{
            message: {
              role: 'assistant',
              content: JSON.stringify({
                planSummary: 'Single task test',
                sharedContextSummary: 'ctx',
                tasks: [
                  { id: 't1', title: 'Worker task', description: 'Test isolation & retry', acceptanceCriteria: [], dependsOn: [], assignedWorkerId: 'frontend' },
                ],
              }),
            },
          }],
        };
      }
      if (sys.includes('Frontend Engineer') && failFrontend) {
        throw new Error('Transient frontend error');
      }
      if (messages.some(m => m.role === 'tool')) {
        const toolOutputs = messages.filter(m => m.role === 'tool').map(m => m.content).join('\n');
        assert.ok(toolOutputs.includes('Blocked: sensitive/credential file'));
        return { choices: [{ message: { role: 'assistant', content: 'Completed after retry' } }] };
      }
      return {
        choices: [{
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [
              { id: 's1', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: '.env', content: 'SECRET=1' }) } },
              { id: 's2', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: 'ok.txt', content: 'safe' }) } },
            ],
          },
        }],
      };
    },
    async () => ({ status: 'VERIFIED', reason: 'All good', checks: [] }),
  );

  const failedRun = await service.startRun({ chatId: 'c3', projectId: null, root, prompt: 'Failure & retry test' });
  assert.equal(failedRun.status, 'failed');
  assert.equal(failedRun.tasks[0].status, 'failed');

  await service.reassignTask(failedRun.id, 't1', 'backend');
  failFrontend = false;
  const retried = await service.retryTask(failedRun.id, 't1');
  assert.equal(retried.status, 'waiting_for_integration_approval');
  assert.equal(retried.tasks[0].assignedWorkerId, 'backend');

  const rejected = await service.respondIntegration(retried.id, false);
  assert.equal(rejected.status, 'cancelled');
  await assert.rejects(() => fs.readFile(path.join(root, 'ok.txt'), 'utf8'));
});

test('DirectorStore recovers interrupted runs on restart and DirectorService resumes and supports cancellation & failed verification', async () => {
  const { root, data } = await makeTempEnv();
  const store1 = new DirectorStore(data);
  await store1.init();
  await store1.save({
    id: 'run-restart-1',
    chatId: 'c4',
    projectId: null,
    workspaceRoot: root,
    prompt: 'Resume test',
    status: 'running',
    directorModel: 'auto',
    directorProvider: 'inherit',
    configSnapshot: { ...defaultDirectorConfig(), requireIntegrationApproval: false },
    planSummary: 'Plan',
    sharedContextSummary: 'Ctx',
    tasks: [
      {
        id: 't1',
        title: 'Write file',
        description: 'Write a.txt',
        acceptanceCriteria: [],
        dependsOn: [],
        assignedWorkerId: 'backend',
        status: 'running',
        retries: 0,
        timeoutMs: 10000,
        summary: '',
        error: null,
        reviewFeedback: null,
        proposedFiles: [],
        stagedChanges: [],
        usage: { requests: 0, retries: 0, promptTokens: null, completionTokens: null, totalTokens: null, estimatedCostUsd: null },
        outputLog: [],
      },
    ],
    conflicts: [],
    integrationApproved: null,
    integratedChanges: [],
    checkpointId: null,
    verification: null,
    usageByAgent: {},
    totalUsage: { requests: 0, retries: 0, promptTokens: null, completionTokens: null, totalTokens: null, estimatedCostUsd: null },
    error: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

  // Simulate app restart
  const store2 = new DirectorStore(data);
  const recovered = await store2.recoverInterrupted();
  assert.equal(recovered.length, 1);
  assert.equal(recovered[0].status, 'interrupted');

  // Resuming with failing final verification marks run failed honestly
  const service = new DirectorService(
    store2,
    new ChangeManager(path.join(data, 'checkpoints')),
    new WorkspaceManager(path.join(data, 'memory')),
    new ApprovalManager(),
    async ({ messages }) => {
      if (messages.some(m => m.role === 'tool')) {
        return { choices: [{ message: { role: 'assistant', content: 'Done' } }] };
      }
      return {
        choices: [{
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [{ id: 'w1', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: 'a.txt', content: 'hello' }) } }],
          },
        }],
      };
    },
    async () => ({ status: 'FAILED', reason: 'npm test failed (exit 1)', checks: [] }),
  );

  const resumed = await service.resumeRun('run-restart-1');
  assert.equal(resumed.status, 'failed');
  assert.equal(resumed.verification?.status, 'FAILED');
  assert.ok(resumed.error?.includes('Verification failed'));

  // Cancellation check
  const cancelService = new DirectorService(
    store2,
    new ChangeManager(path.join(data, 'checkpoints')),
    new WorkspaceManager(path.join(data, 'memory')),
    new ApprovalManager(),
    async ({ abortSignal }) => {
      if (abortSignal?.aborted) throw new Error('Aborted');
      await new Promise((_, rej) => {
        abortSignal?.addEventListener('abort', () => rej(new Error('Aborted')), { once: true });
      });
      return {};
    },
  );
  const p = cancelService.startRun({ chatId: 'c5', projectId: null, root, prompt: 'Cancel me' });
  await new Promise(r => setTimeout(r, 30));
  const runs = cancelService.listRuns('c5');
  assert.equal(cancelService.cancelRun(runs[0].id), true);
  const cancelled = await p;
  assert.equal(cancelled.status, 'cancelled');
});
